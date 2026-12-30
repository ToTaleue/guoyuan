"""Synthetic contracts. Run from this directory with python -m unittest -v."""

import csv
import json
import math
import statistics
import unittest
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from regime import features
from regime.alerts import metrics, replay, rules, totals
from regime.batch import DAILY, build, dws_groups
from regime.inputs import Series, audited_csv, dwd_export, sha256, staged_batch
from regime.model import EQUITY, fit, predict

DAY = date(2022, 1, 1)
END = DAY + timedelta(days=129)
VALID = END + timedelta(days=35)


def prices(n=200):
    return [100 + math.sin(i / 3) * (i % 7 + 1) + 5 * math.cos(i / 12) for i in range(n)]


def make(values, measure="close", code="000300.SH"):
    rows = [
        {
            "trade_date": DAY + timedelta(days=i),
            "value": Decimal(str(v)).quantize(Decimal("1e-9")),
            "source_file_id": "a" * 64,
            "source_line": i + 2,
            "batch_id": "b" * 64,
        }
        for i, v in enumerate(values)
    ]
    return Series(code, None, measure, "percent" if measure == "yield" else "index_points", rows)


def write_csv(path, header, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(header.split(","))
        writer.writerows(rows)


class FeaturesTest(unittest.TestCase):
    def test_cross_asset_confirmation_is_conservative_and_ignores_reference(self):
        g = {"positive_momentum_count": 3, "strong_rsi_count": 3,
             "mean_correlation_60": 0.70, "risk_appetite_20": 0}
        confirm = features.confirm_equity
        self.assertEqual(confirm([2, 1, 1, 1], g), ("偏多", "risk_on"))
        self.assertEqual(confirm([2, 1, 1, 1], dict(g, reference_label="偏空")), ("偏多", "risk_on"))
        for field, lower in (("positive_momentum_count", 2), ("strong_rsi_count", 2),
                             ("mean_correlation_60", 0.69), ("risk_appetite_20", -0.001)):
            self.assertEqual(confirm([1, 1, 2, 1], {**g, field: lower}), ("震荡／分化", "unchanged"))
            self.assertEqual(confirm([2, 1, 2, 1], {**g, field: None}), ("震荡／分化", "incomplete"))
        weak = dict(g, mean_correlation_60=0.3, risk_appetite_20=-0.01)
        self.assertEqual(confirm([2, 2, 1, 1], weak), ("偏多", "two_votes"))
        self.assertEqual(confirm([2, 2, 1, 0], g), ("震荡／分化", "unchanged"))
        self.assertEqual(confirm([2, 0, 0, 0], g)[0], "偏空")
        self.assertIsNone(confirm([2, 2, 1, None], g)[0])

    def test_daily_simple_not_annualized_and_causal(self):
        source = list(range(100, 121))
        rows = list(features.daily(make(source)))
        last = rows[-1]
        self.assertIsNone(rows[0]["return_1d"])
        self.assertIsNone(rows[19]["volatility_20"])
        self.assertAlmostEqual(last["return_1d"], 1 / 119)
        self.assertAlmostEqual(last["volatility_20"], statistics.stdev(1 / i for i in range(100, 120)))
        self.assertAlmostEqual(last["momentum_20"], 0.2)
        self.assertAlmostEqual(last["trend_20"], 120 / 110.5 - 1)
        self.assertAlmostEqual(last["reversal_5"], -5 / 115)
        self.assertEqual((last["lower_20"], last["upper_20"], last["breakout"]), (100, 119, 1))
        self.assertEqual(list(features.daily(make(source + [2])))[:-1], rows)
        self.assertIsNone(last["available_at"])

    def test_negative_wti_does_not_bridge_returns_or_erase_raw_window(self):
        rows = list(features.daily(make([10] * 20 + [-13.1] + [10] * 21)))
        self.assertEqual(rows[20]["breakout"], -1)
        self.assertIsNotNone(rows[20]["ma_20"])
        self.assertIsNone(rows[20]["return_1d"])
        self.assertIsNone(rows[21]["return_1d"])
        self.assertEqual(rows[22]["return_1d"], 0)
        self.assertIsNone(rows[40]["volatility_20"])
        self.assertEqual(rows[40]["lower_20"], -13.1)
        self.assertEqual(rows[41]["volatility_20"], 0)
        self.assertEqual(rows[41]["breakout"], 0)

    def test_bps_and_missing_curve_leg(self):
        rows = list(features.daily(make([-0.02, -0.01, 0.01], "yield")))
        self.assertIsNone(rows[1]["return_1d"])
        self.assertAlmostEqual(rows[1]["yield_change_1d_bp"], 1)
        curves = list(features.curve({features.BONDS[0]: rows, features.BONDS[2]: rows[1:]}))
        self.assertIsNone(curves[0]["spread_10y_1y_bp"])
        self.assertEqual(curves[-1]["spread_10y_1y_bp"], 0)
        self.assertIsNone(curves[-1]["spread_30y_10y_bp"])

    def test_joint_returns_require_matching_beginning_and_end(self):
        equities = {code: list(features.daily(make(prices(63), code=code))) for code in features.EQUITIES}
        missing = make(prices(63), code=features.EQUITIES[0])
        missing.rows.pop(31)
        equities[missing.wind_code] = list(features.daily(missing))
        refs = list(features.equity_group(equities))
        self.assertIsNone(refs[31]["reference_label"])
        self.assertEqual(refs[32]["sample_count"], 30)
        self.assertIsNone(refs[-2]["correlation_60"])
        self.assertAlmostEqual(refs[-1]["mean_correlation_60"], 1)
        self.assertAlmostEqual(refs[-1]["risk_appetite_20"], 0)
        covariance, corr, mean = features.matrix([[0, i, i, i] for i in range(60)])
        self.assertEqual(covariance[0], 0)
        self.assertIsNone(corr[1])
        self.assertIsNone(mean)

    def test_ema_vote_and_missing_day(self):
        group = {code: list(features.daily(make(range(1, 54), code=code))) for code in features.EQUITIES}
        group[features.EQUITIES[0]].pop(-1)
        rows = list(features.equity_group(group))
        self.assertIsNone(rows[48]["reference_label"])
        self.assertEqual(rows[49]["ema50"][0], 25.5)
        self.assertEqual(rows[49]["reference_label"], "偏多")
        self.assertIsNone(rows[-1]["reference_label"])


class ModelTest(unittest.TestCase):
    def setUp(self):
        self.rows = list(features.daily(make(prices())))
        self.fitted = fit(self.rows, END)

    def test_scaled_equity_is_causal_and_preserves_alert_threshold(self):
        features.equity_inputs(self.rows)
        changed = list(features.daily(make(prices(130) + [9000] * 70)))
        features.equity_inputs(changed)
        self.assertEqual(self.rows[:130], changed[:130])
        self.assertNotIn("rsi_14", self.rows[13])
        self.assertNotIn("macd_scaled_dif", self.rows[24])
        self.assertEqual(self.rows[24]["window_status"], "ok")
        self.assertTrue(all(k in self.rows[25] for k in EQUITY))
        new = fit(self.rows, END, names=EQUITY)
        self.assertEqual(new, fit(changed, END, names=EQUITY))
        self.assertEqual(new["volatility_95"], self.fitted["volatility_95"])
        self.assertEqual(new["train_rows"], self.fitted["train_rows"] - 5)
        self.assertNotEqual(new["model_version"], self.fitted["model_version"])
        self.assertEqual(new["input_version"], features.EQUITY_VERSION)
        self.assertEqual(len(replay(self.rows, new, rules(), END, VALID)[0]), 70)
        flat = list(features.daily(make([100] * 40)))
        features.equity_inputs(flat)
        self.assertEqual([flat[-1][k] for k in EQUITY], [0, 0, 50, 0, 0])

    def test_fit_is_frozen_and_pointwise_replay_matches(self):
        changed = list(features.daily(make(prices(130) + [9000] * 70)))
        self.assertEqual(self.fitted, fit(changed, END))
        self.assertGreaterEqual(sum(self.fitted["explained_variance"]), 0.95)
        restored = json.loads(json.dumps(self.fitted))
        batch = predict(self.fitted, self.rows[130:])
        individual = [predict(restored, [r])[0] for r in self.rows[130:]]
        self.assertEqual([p["state"] for p in batch], [p["state"] for p in individual])
        np.testing.assert_allclose([p["distance"] for p in batch], [p["distance"] for p in individual])
        self.assertTrue(all(0 <= p["separation"] <= 1 for p in batch))

    def test_degenerate_training_and_bad_version(self):
        self.assertIsNone(fit(self.rows[:50], END))
        self.assertIsNone(fit(list(features.daily(make([100] * 200))), END))
        with self.assertRaisesRegex(ValueError, "Incompatible"):
            predict(self.fitted, [dict(self.rows[-1], feature_version="old")])
        with self.assertRaisesRegex(ValueError, "version"):
            predict(dict(self.fitted, volatility_95=1), self.rows[-1:])

    def test_rules_only_change_candidates_and_splits_do_not_share_future_labels(self):
        baseline, events = replay(self.rows, self.fitted, rules(), END, VALID)
        other, changed = replay(self.rows, self.fitted, rules({"consecutive": 4}), END, VALID)
        self.assertEqual(baseline, other)
        self.assertTrue(events)
        self.assertTrue({e["event_id"] for e in events}.isdisjoint(e["event_id"] for e in changed))
        for split in ("validation", "test"):
            report = metrics(self.rows, baseline, events, self.fitted, split)
            self.assertEqual(report["eligible"], 30)
        self.assertIsNone(totals([])["precision"])
        for invalid in ({"x": 1}, {"volatility_multiplier": float("nan")}, {"consecutive": True}):
            with self.assertRaises(ValueError):
                rules(invalid)

    def test_threshold_crossing_respects_training_boundary(self):
        threshold = self.fitted["volatility_95"]
        for i in range(129, 133):
            self.rows[i]["volatility_20"] = threshold * (2 if i != 131 else 0.5)
        _, events = replay(self.rows, self.fitted, rules(), END, VALID)
        high = [e for e in events if e["kind"] == "high_volatility"]
        self.assertEqual(high[0]["trade_date"], self.rows[132]["trade_date"])
        self.assertEqual(high[0]["unit"], "ratio")

    def test_unusable_windows_break_runs_and_forbid_forward_evaluation_across_gap(self):
        self.rows[140]["window_status"] = "nonpositive_price"
        states, events = replay(self.rows, self.fitted, rules(), END, VALID)
        self.assertEqual(next(s for s in states if s["row_index"] == 141)["run_length"], 1)
        self.assertFalse(any(e["trade_date"] == self.rows[141]["trade_date"] for e in events))
        report = metrics(self.rows, states, events, self.fitted, "validation")
        self.assertEqual(report["eligible"], 24)


class InputTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_main_manifest_and_checksum(self):
        # Represent v1 directly so this contract stays testable after the staging demo is retired.
        import hashlib

        item = make(prices(3))
        source = {
            "asset_id": item.wind_code,
            "name": "test.csv",
            "display_name": "test",
            "calendar": "SSE",
            "measure": item.measure,
            "source_file_id": "a" * 64,
        }
        manifest = {
            "dataset": "market_daily",
            "schema_version": 1,
            "adapter_version": 1,
            "catalog_sha256": "c" * 64,
            "sources": [source],
        }
        batch = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()
        rows = [
            dict(r, batch_id=batch, asset_id=item.wind_code, measure=item.measure, unit=item.unit)
            for r in item.rows
        ]
        path = self.root / "market_daily.parquet"
        pq.write_table(pa.Table.from_pylist(rows), path)
        rejects = self.root / "rejects.jsonl"
        rejects.write_bytes(b"")
        source.update(accepted_rows=3, input_rows=3, rejected_rows=0, duplicate_rows=0)
        manifest.update(batch_id=batch, files={p.name: sha256(p) for p in (path, rejects)})
        (self.root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        [accepted] = staged_batch(self.root)
        self.assertEqual(accepted.wind_code, item.wind_code)
        path.write_bytes(b"corrupt")
        with self.assertRaisesRegex(ValueError, "checksum"):
            list(staged_batch(self.root))

    def test_cleaned_decisions_validate_source_and_preserve_physical_lines(self):
        (self.root / "market").mkdir()
        write_csv(
            self.root / "dim_asset.csv",
            "wind_code,name,measure,unit,row_count,start_date,end_date",
            [("N225.GI", "nikkei", "close", "index_points", 3, DAY, DAY + timedelta(days=2))],
        )
        file = self.root / "nikkei.csv"
        values = [(DAY + timedelta(days=i), i + 1) for i in range(3)]
        write_csv(file, "date,close", values)
        write_csv(
            self.root / "market/market_quality.csv",
            "wind_code,source_file,source_line,date,value,action,reason",
            [
                ("N225.GI", "nikkei.csv", 2, DAY, 1, "exclude", "closed"),
                ("N225.GI", "nikkei.csv", 3, DAY + timedelta(days=1), 2, "review", "check"),
            ],
        )
        [asset] = audited_csv(self.root, self.root)
        self.assertEqual([r["source_line"] for r in asset.rows], [3, 4])
        self.assertEqual(asset.rows[0]["audit"], "review:check")
        write_csv(file, "date,close", [(DAY, 10), *values[1:]])
        with self.assertRaisesRegex(ValueError, "stale"):
            list(audited_csv(self.root, self.root))

    def test_dwd_numeric_ids_fail_closed(self):
        source = make(prices(4))
        dictionary = self.root / "dim.csv"
        code = source.wind_code
        write_csv(dictionary, "asset_id,wind_code,measure,unit", [(77, code, "close", source.unit)])
        path = self.root / "daily.parquet"
        rows = [dict(r, asset_id=77, measure="close") for r in source.rows]
        pq.write_table(pa.Table.from_pylist(rows[::-1]), path)
        [mapped] = dwd_export(path, dictionary)
        self.assertEqual((mapped.asset_id, mapped.wind_code, mapped.rows[0]["trade_date"]), (77, code, DAY))
        pq.write_table(pa.Table.from_pylist(rows + rows[:1]), path)
        with self.assertRaisesRegex(ValueError, "duplicate date"):
            list(dwd_export(path, dictionary))
        pq.write_table(pa.Table.from_pylist([dict(rows[0], asset_id=88)]), path)
        with self.assertRaisesRegex(ValueError, "Unmapped"):
            list(dwd_export(path, dictionary))

    def test_dwd_fixed_strings_large_ids_and_unknown_availability(self):
        item = make(prices(90))
        key = 2**63 + 677
        write_csv(
            self.root / "dim.csv",
            "asset_id,wind_code,measure,unit",
            [(key, item.wind_code, "close", "index_points")],
        )
        imported = datetime(2026, 1, 1, tzinfo=UTC)
        data = pa.Table.from_pylist(
            [
                dict(r, measure="close", source_file_id=b"a" * 64, batch_id=b"b" * 64, imported_at=imported)
                for r in item.rows
            ]
        )
        data = data.append_column("asset_id", pa.array([key] * len(item.rows), type=pa.uint64()))
        pq.write_table(data, self.root / "daily.parquet")
        [asset] = dwd_export(self.root / "daily.parquet", self.root / "dim.csv")
        self.assertEqual(asset.asset_id, key)
        [last] = list(features.daily(asset))[-1:]
        self.assertIsNone(last["available_at"])
        self.assertEqual(last["source_file_id"], "a" * 64)

    def test_dws_rejects_wrong_units_version_bad_window_and_wrong_order(self):
        rows = list(features.daily(make(prices(23))))
        path = self.root / "features.parquet"
        for change in (
            {"feature_version": "legacy"},
            {"change_unit": "bp"},
            {"volatility_20": None},
            {"trade_date": DAY},
            {"return_1d": float("inf")},
            {"sample_count": 2},
        ):
            with self.subTest(change=change):
                bad = rows[:-1] + [dict(rows[-1], **change)]
                pq.write_table(pa.Table.from_pylist(bad, schema=DAILY), path)
                with self.assertRaises(ValueError):
                    list(dws_groups(path))

    def test_short_history_outputs_features_without_fabricating_model(self):
        folder = self.root / "short"
        report = build([list(features.daily(make(prices(28))))], folder, source="synthetic")
        self.assertEqual(report["model_count"], 0)
        self.assertEqual(pq.read_metadata(folder / "dws_asset_daily.parquet").num_rows, 28)
        self.assertEqual(pq.read_metadata(folder / "ads_market_regime.parquet").num_rows, 0)
        self.assertFalse((folder / "dws_cn_equity.parquet").exists())

    def test_liquidity_excludes_today_and_anonymous_series(self):
        write_csv(
            self.root / "indicator_catalog.csv",
            "indicator_code,frequency,unit",
            [(features.TURNOVER, "daily", "万亿元")],
        )
        write_csv(
            self.root / "indicator_quality.csv",
            "indicator_code,accepted,rejected,conflict,source_file_id",
            [(features.TURNOVER, 21, 0, 0, "a" * 64)],
        )
        rows = [
            (
                features.TURNOVER,
                DAY + timedelta(days=i),
                100 if i < 20 else 120,
                "a" * 64,
                "Sheet1",
                i + 2,
                "B",
            )
            for i in range(21)
        ]
        rows.insert(0, ("X01/序列1", DAY, 2000, "a" * 64, "X01", 2, "B"))
        write_csv(
            self.root / "indicator_observations.csv",
            "indicator_code,observation_date,value,source_file_id,source_sheet,source_row,source_column",
            rows,
        )
        result = list(features.liquidity(self.root))
        self.assertEqual(len(result), 21)
        self.assertIsNone(result[-2]["liquidity_20"])
        self.assertAlmostEqual(result[-1]["liquidity_20"], 0.2)

    def test_equity_refit_from_old_dws_and_frozen_replay(self):
        samples = [make(prices(), code=k) for k in (*features.EQUITIES, "ALT")]
        options = {"source": "synthetic", "train_end": END, "validation_end": VALID}
        old, new, replayed = (self.root / name for name in ("base", "signals", "replayed"))
        build((list(features.daily(s)) for s in samples), old, **options)
        build(dws_groups(old / "dws_asset_daily.parquet"), new, equity_signals=True, **options)
        original = json.loads((old / "models.json").read_bytes())
        frozen = json.loads((new / "models.json").read_bytes())
        self.assertEqual(original["ALT"], frozen["ALT"])
        for code in features.EQUITIES:
            self.assertEqual(frozen[code]["input_version"], features.EQUITY_VERSION)
            self.assertEqual(original[code]["volatility_95"], frozen[code]["volatility_95"])
        build(dws_groups(new / "dws_asset_daily.parquet"), replayed, frozen=frozen, **options)
        self.assertEqual((new / "manifest.json").read_bytes(), (replayed / "manifest.json").read_bytes())

    def test_end_to_end_frozen_reuse_atomicity_and_counts(self):
        def inputs():
            assets = [make(prices(), code=k) for k in features.EQUITIES] + [
                make(prices(), "yield", features.BONDS[0])
            ]
            return (list(features.daily(s)) for s in assets)

        config = {"train_end": END, "validation_end": VALID, "source": "synthetic"}
        first, second = self.root / "first", self.root / "second"
        report = build(inputs(), first, **config)
        self.assertEqual(report["model_count"], 5)
        self.assertEqual(report["cn_equity"]["rule_comparison"]["test"]["compared"], 35)
        self.assertEqual(pq.read_metadata(first / "dws_asset_daily.parquet").num_rows, 1000)
        self.assertEqual(pq.read_metadata(first / "ads_market_regime.parquet").num_rows, 350)
        for name in ("ads_market_regime.parquet", "ads_alert_candidate.parquet"):
            output = pq.read_table(first / name)
            self.assertTrue({"measure", "source_available_at", "available_at", "sample_count", "window_status"}
                            <= set(output.column_names))
            self.assertEqual(output["available_at"].null_count, len(output))
            self.assertEqual(output["source_available_at"].null_count, len(output))
            self.assertTrue(all(v == "ok" for v in output["window_status"].to_pylist()))
            self.assertTrue(all(n == 20 for n in output["sample_count"].to_pylist()))
        self.assertEqual(pq.read_metadata(first / "ads_cn_equity_regime.parquet").num_rows, 70)
        frozen = json.loads((first / "models.json").read_text(encoding="utf-8"))
        self.assertEqual(
            build(dws_groups(first / "dws_asset_daily.parquet"), second, frozen=frozen, **config), report
        )
        self.assertEqual((first / "manifest.json").read_bytes(), (second / "manifest.json").read_bytes())
        with self.assertRaisesRegex(ValueError, "new output"):
            build(inputs(), first, **config)
        bad = self.root / "bad"
        with self.assertRaisesRegex(ValueError, "missing frozen"):
            build(inputs(), bad, frozen={}, **config)
        self.assertFalse(bad.exists())


if __name__ == "__main__":
    unittest.main()
