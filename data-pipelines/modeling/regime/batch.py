"""Materialize independent, versioned local Parquet outputs before deployment."""

import json
import math
import shutil
import uuid
from collections import Counter
from contextlib import ExitStack
from datetime import date
from itertools import groupby
from operator import itemgetter

import pyarrow as pa
import pyarrow.parquet as pq

from . import features
from .alerts import metrics, replay, rules, totals
from .inputs import artifact_path, check, sha256, validate_observation
from .model import EQUITY as EQUITY_FIELDS
from .model import PRICE, TRAIN_START, YIELD, fit

TEXT, NUMBER, DAY = pa.string(), pa.float64(), pa.date32()
UTC = pa.timestamp("us", tz="UTC")
KEY = {
    "wind_code": TEXT,
    "asset_id": pa.uint64(),
    "trade_date": DAY,
    "batch_id": TEXT,
    "feature_version": TEXT,
    "available_at": UTC,
}
DAILY = pa.schema(
    {
        **KEY,
        "measure": TEXT,
        "value": pa.decimal128(24, 12),
        "unit": TEXT,
        "source_file_id": TEXT,
        "source_line": pa.uint32(),
        "source_available_at": UTC,
        "audit": TEXT,
        "sample_count": pa.uint8(),
        "window_status": TEXT,
        "change_unit": TEXT,
        "return_1d": NUMBER,
        "yield_change_1d_bp": NUMBER,
        "volatility_20": NUMBER,
        "momentum_20": NUMBER,
        "drawdown_20": NUMBER,
        "reversal_5": NUMBER,
        "ma_20": NUMBER,
        "trend_20": NUMBER,
        "upper_20": NUMBER,
        "lower_20": NUMBER,
        "breakout": pa.int8(),
    }
)
# Optional model-only columns. Old DWS exports remain valid inputs to a refit.
EQUITY_DAILY = pa.schema([*DAILY, *(pa.field(k, NUMBER) for k in EQUITY_FIELDS if k not in DAILY.names)])
PREDICTION = {
    **KEY,
    "measure": TEXT,
    "source_available_at": UTC,
    "sample_count": pa.uint8(),
    "window_status": TEXT,
    "model_version": TEXT,
    "split": TEXT,
}
STATES = pa.schema(
    {
        **PREDICTION,
        "state": pa.int8(),
        "state_name": TEXT,
        "run_length": pa.uint32(),
        "separation": NUMBER,
        "distance": NUMBER,
        "deviation_feature": TEXT,
        "deviation_z": NUMBER,
    }
)
ALERTS = pa.schema(
    {
        **PREDICTION,
        "rule_version": TEXT,
        "event_id": TEXT,
        "kind": TEXT,
        "actual": NUMBER,
        "threshold": NUMBER,
        "previous": NUMBER,
        "unit": TEXT,
    }
)
GROUP = {"feature_version": TEXT, "available_at": UTC}
CURVE = pa.schema(
    {
        **GROUP,
        "trade_date": DAY,
        "spread_10y_1y_bp": NUMBER,
        "spread_5y_1y_bp": NUMBER,
        "spread_30y_10y_bp": NUMBER,
    }
)
EQUITY = pa.schema(
    {
        **GROUP,
        "trade_date": DAY,
        "sample_count": pa.uint8(),
        "risk_appetite_20": NUMBER,
        "mean_correlation_60": NUMBER,
        "correlation_60": pa.list_(NUMBER),
        "covariance_60": pa.list_(NUMBER),
        "votes": pa.list_(pa.int8()),
        "dif": pa.list_(NUMBER),
        "ema50": pa.list_(NUMBER),
        "reference_label": TEXT,
    }
)
COMPARISON = pa.schema(
    {
        **GROUP,
        "trade_date": DAY,
        "split": TEXT,
        "reference_label": TEXT,
        "model_label": TEXT,
        "states": pa.list_(pa.int8()),
        "model_versions": pa.list_(TEXT),
    }
)
EQUITY_CONTEXT = pa.schema(
    [*EQUITY, pa.field("positive_momentum_count", pa.int8()), pa.field("strong_rsi_count", pa.int8())]
)
CONTEXT_COMPARISON = pa.schema(
    [*COMPARISON, pa.field("context_label", TEXT), pa.field("context_reason", TEXT), pa.field("context_version", TEXT)]
)
LIQUIDITY = pa.schema(
    {
        **GROUP,
        "observation_date": DAY,
        "sample_count": pa.uint8(),
        "turnover_trillion": NUMBER,
        "liquidity_20": NUMBER,
        "source_file_id": TEXT,
        "source_sheet": TEXT,
        "source_row": pa.uint32(),
        "source_column": TEXT,
    }
)
SPLITS = ("validation", "test")


def dws_groups(path):
    """Consume the same daily schema after Flink export, grouped by code in date order."""
    parquet = pq.ParquetFile(path)
    check(set(DAILY.names) <= set(parquet.schema_arrow.names), "Incomplete DWS schema")
    stream = (row for batch in parquet.iter_batches(columns=DAILY.names) for row in batch.to_pylist())
    identity = itemgetter("wind_code", "asset_id", "measure", "unit", "change_unit")
    ids = set()
    for code, group in groupby(stream, key=itemgetter("wind_code")):
        rows = list(group)
        first = rows[0]
        key = first["asset_id"]
        if key is not None:
            check(type(key) is int and 0 < key < 2**64 and key not in ids, f"{code}: invalid or reused ID")
            ids.add(key)
        bond = first["measure"] == "yield"
        check(
            isinstance(code, str)
            and code.strip()
            and first["unit"]
            and first["measure"] in ("yield", "close")
            and (not bond or first["unit"] == "percent")
            and first["change_unit"] == ("bp" if bond else "ratio"),
            f"{code}: invalid DWS units",
        )
        previous = None
        for row in rows:
            validate_observation(row, previous)
            previous = row["trade_date"]
            check(
                identity(row) == identity(first) and row["feature_version"] == features.VERSION,
                f"{code}: inconsistent DWS contract or version",
            )
            check(
                row["window_status"] in {"warmup", "ok", "nonpositive_price"}
                and 0 <= row["sample_count"] <= 20,
                f"{code}: invalid window",
            )
            if row["window_status"] == "ok":
                check(
                    row["sample_count"] == 20
                    and row["volatility_20"] is not None
                    and row["volatility_20"] >= 0
                    and (bond or row["value"] > 0)
                    and all(row[k] is not None and math.isfinite(row[k]) for k in (YIELD if bond else PRICE)),
                    f"{code} {previous}: incomplete daily features",
                )
        yield rows


def write_json(path, data):
    content = json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False)
    path.write_text(content + "\n", encoding="utf-8")


def write_group(directory, name, schema, rows):
    # A date-only multi-source join does not establish point-in-time availability.
    records = [dict(row, feature_version=features.VERSION, available_at=None) for row in rows]
    pq.write_table(pa.Table.from_pylist(records, schema=schema), directory / name, compression="zstd")


def compare_equities(group, states, validation_end):
    agreement = {split: Counter() for split in SPLITS}
    labels = Counter()
    comparisons = []
    for row in group:
        day = row["trade_date"]
        members = [states.get((code, day)) for code in features.EQUITIES]
        if row["reference_label"] is not None:
            labels[row["reference_label"]] += 1
            if None not in members:
                votes = [s["state"] for s in members]
                label = "偏多" if votes.count(2) >= 3 else "偏空" if votes.count(0) >= 3 else "震荡／分化"
                context, reason = features.confirm_equity(votes, row)
                split = "validation" if day <= validation_end else "test"
                agreement[split].update(compared=1, agreed=int(label == row["reference_label"]))
                comparisons.append(
                    {
                        "trade_date": day,
                        "split": split,
                        "reference_label": row["reference_label"],
                        "model_label": label,
                        "context_label": context,
                        "context_reason": reason,
                        "context_version": features.CONTEXT_VERSION,
                        "states": votes,
                        "model_versions": [s["model_version"] for s in members],
                    }
                )
    return comparisons, {
        "order": list(features.EQUITIES),
        "reference_days": dict(labels),
        "rule_comparison": {
            s: {"compared": c["compared"], "agreed": c["agreed"]} for s, c in agreement.items()
        },
    }


def build(
    groups,
    output,
    *,
    source,
    warehouse=None,
    indicators=None,
    train_end=date(2023, 12, 31),
    validation_end=date(2024, 12, 31),
    options=None,
    frozen=None,
    equity_signals=False,
):
    check(TRAIN_START <= train_end < validation_end, "Invalid train/validation dates")
    if frozen is not None:
        check(not equity_signals, "Frozen models determine the equity input version")
        equity_signals = any(m.get("input_version") == features.EQUITY_VERSION for m in frozen.values())
    output = artifact_path(output)
    check(not output.exists(), f"Choose a new output directory: {output}")
    config = rules(options)
    models, reports, group_rows, group_states = {}, {}, {}, {}
    report = {
        "mode": "historical_replay",
        "source": source,
        "feature_version": features.VERSION,
        "rules": config,
        "train_start": TRAIN_START.isoformat(),
        "train_end": train_end.isoformat(),
        "validation_end": validation_end.isoformat(),
        "assets": reports,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    # Windows keeps a TemporaryDirectory's private ACL after rename. Inherit the
    # output parent's permissions so a later Docker bind mount can read the files.
    directory = output.with_name(".building-" + uuid.uuid4().hex)
    directory.mkdir()
    try:
        with ExitStack() as stack:

            def writer(name, schema):
                return stack.enter_context(
                    pq.ParquetWriter(directory / name, schema=schema, compression="zstd")
                )

            schema = EQUITY_DAILY if equity_signals else DAILY
            dws = writer("dws_asset_daily.parquet", schema)
            ads = writer("ads_market_regime.parquet", STATES)
            alerts = writer("ads_alert_candidate.parquet", ALERTS)
            for rows in groups:
                first = rows[0]
                code = first["wind_code"]
                check(code not in reports, f"Duplicate asset {code}")
                if code in features.EQUITIES + features.BONDS:
                    check(
                        first["measure"] == ("yield" if code in features.BONDS else "close"),
                        f"Unexpected measure for {code}",
                    )
                    group_rows[code] = rows
                enhanced = equity_signals and code in features.EQUITIES
                if enhanced:
                    features.equity_inputs(rows)
                dws.write_table(pa.Table.from_pylist(rows, schema=schema))
                summary = reports[code] = {
                    "rows": len(rows),
                    "unit": first["unit"],
                    "measure": first["measure"],
                    "asset_id": str(first["asset_id"]) if first["asset_id"] is not None else None,
                    "batch_ids": sorted({r["batch_id"] for r in rows}),
                    "windows": dict(Counter(r["window_status"] for r in rows)),
                }
                if frozen is None:
                    model = fit(rows, train_end, names=EQUITY_FIELDS if enhanced else None)
                else:
                    check(
                        code in frozen and frozen[code]["train_end"] == train_end.isoformat(),
                        f"{code}: missing frozen model or train date mismatch",
                    )
                    model = frozen[code]
                    check(
                        model.get("input_version") == (features.EQUITY_VERSION if enhanced else None),
                        f"{code}: inconsistent frozen input version",
                    )
                    check(
                        any(
                            r["trade_date"].isoformat() == model["train_last"] and r["window_status"] == "ok"
                            for r in rows
                        ),
                        f"{code}: missing training context for alert replay",
                    )
                if model is None:
                    summary["skipped"] = "insufficient or degenerate training data"
                    continue
                models[code] = model
                states, events = replay(rows, model, config, train_end, validation_end)
                if code in features.EQUITIES:
                    group_states.update({(code, s["trade_date"]): s for s in states})
                ads.write_table(pa.Table.from_pylist(states, schema=STATES))
                alerts.write_table(pa.Table.from_pylist(events, schema=ALERTS))
                summary["model_version"] = model["model_version"]
                if enhanced:
                    summary["input_version"] = features.EQUITY_VERSION
                for split in SPLITS:
                    summary[split] = metrics(rows, states, events, model, split)

        check(reports, "No market data")
        if set(features.BONDS).intersection(group_rows):
            write_group(directory, "dws_cn_curve.parquet", CURVE, features.curve(group_rows))
        if set(features.EQUITIES) <= group_rows.keys():
            group = list(features.equity_group(group_rows))
            comparisons, report["cn_equity"] = compare_equities(group, group_states, validation_end)
            if equity_signals:
                report["cn_equity"]["context_version"] = features.CONTEXT_VERSION
                report["cn_equity"]["context_reasons"] = dict(Counter(r["context_reason"] for r in comparisons))
            write_group(directory, "dws_cn_equity.parquet", EQUITY_CONTEXT if equity_signals else EQUITY, group)
            write_group(directory, "ads_cn_equity_regime.parquet",
                        CONTEXT_COMPARISON if equity_signals else COMPARISON, comparisons)
        if warehouse is not None:
            report["package_id"] = warehouse.package_id
            report["indicator_observations_sha256"] = warehouse.datasets["dwd_indicator_value"]["facts"][
                "sha256"
            ]
        elif indicators is not None:
            report["indicator_observations_sha256"] = sha256(indicators / "indicator_observations.csv")
        if indicators is not None or warehouse is not None:
            write_group(
                directory,
                "dws_commodity_liquidity.parquet",
                LIQUIDITY,
                features.liquidity(indicators, warehouse=warehouse),
            )
        report["totals"] = {s: totals([r[s] for r in reports.values() if s in r]) for s in SPLITS}
        report["model_count"] = len(models)
        write_json(directory / "models.json", models)
        write_json(directory / "report.json", report)
        files = {}
        for path in sorted(directory.iterdir()):
            files[path.name] = {"sha256": sha256(path)}
            if path.suffix == ".parquet":
                files[path.name]["rows"] = pq.read_metadata(path).num_rows
        write_json(
            directory / "manifest.json",
            {"schema_version": 1, "feature_version": features.VERSION, "files": files},
        )
        directory.rename(output)
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise
    return report
