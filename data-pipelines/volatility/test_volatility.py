"""Synthetic checks for causality, scoring boundaries and immutable rules."""

import json
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from compare_models import paired_test, rule_sha, select_candidate
from evaluation import (
    added_coverage,
    concentration,
    decisions,
    digest,
    episode_diagnostics,
    episode_stats,
    read_rule,
)
from persistence import calibrate, persistent_flags
from risk import (
    FEATURES,
    TRAIN,
    VALID,
    Series,
    counts,
    design,
    factors,
    forward,
    logistic,
    score_metrics,
    scores,
    signals,
)
from validation import evaluate, out_of_fold


def series():
    rng = np.random.default_rng(622)
    day = np.arange("2021-01-01", "2025-03-01", dtype="datetime64[D]")
    changes = rng.standard_t(4, len(day))
    vol = np.full(len(day), np.nan)
    vol[19:] = np.lib.stride_tricks.sliding_window_view(changes, 20).std(axis=1, ddof=1)
    ok = np.isfinite(vol)
    return Series("SAMPLE", "a" * 64, "close", day, ok, factors(changes, vol, False), forward(changes, ok))


class RiskTest(unittest.TestCase):
    def test_tail_terms_follow_wire_order_and_preserve_original_columns(self):
        x = np.array([[0.0, 0.7, 1.0, 2.0, 4.0, 10.0, 20.0, 3.0, 2.0, 1.0]])
        expanded = design(x, "excess-v1")
        self.assertEqual(expanded.shape, (1, 18))
        np.testing.assert_equal(expanded[:, :11], design(x))
        np.testing.assert_allclose(expanded[0, 11:], np.log([1, 1, 1, 2, 4, 10, 20]))
        beta = np.zeros(18)
        beta[15] = 1.0
        self.assertAlmostEqual(scores(x, beta, design_name="excess-v1")["pooled"][0], 0.8)
        with self.assertRaisesRegex(ValueError, "Unknown risk design"):
            design(x, "unknown")

    def test_tail_fit_excludes_boundary_and_post_training_labels(self):
        s = series()
        changed = s.future.copy()
        changed[s.days >= TRAIN - np.timedelta64(4, "D")] = 1e6
        beta = logistic([s], TRAIN, design_name="excess-v1")
        self.assertEqual(len(beta), 18)
        self.assertEqual(beta, logistic([replace(s, future=changed)], TRAIN, design_name="excess-v1"))

    def test_rule_includes_design_and_matching_weights(self):
        rule = {
            "version": "volatility-risk-v1", "train_end": str(TRAIN), "validation_end": str(VALID),
            "features": list(FEATURES), "coefficients": [0] * 11, "watch": 0.2,
            "profiles": {k: {"gate": 1.0, "cutoff": 0.3} for k in ("balanced", "precise", "sensitive")},
        }
        with TemporaryDirectory() as work:
            p = Path(work)

            def load_rule():
                (p / "rule.json").write_bytes(json.dumps(rule, sort_keys=True, separators=(",", ":")).encode())
                (p / "rule.sha256").write_text(rule_sha(rule), encoding="ascii")
                return read_rule(p)

            _, original = load_rule()
            rule["design"] = "excess-v1"
            with self.assertRaisesRegex(ValueError, "coefficients"):
                load_rule()
            rule["coefficients"] += [0] * 7
            self.assertNotEqual(original, load_rule()[1])
            for threshold, gap in ((0, 3), (1, 3), ("0.4", 3), (True, 3), (0.4, 1), (0.4, 21), (0.4, 3.0)):
                rule["persistence"] = {"threshold": threshold, "gap": gap}
                with self.assertRaisesRegex(ValueError, "persistence"):
                    load_rule()
            rule["persistence"] = {"threshold": 0.4, "gap": 3}
            self.assertEqual(load_rule()[0]["persistence"]["gap"], 3)
            rule["design"] = "unrecognized"
            with self.assertRaisesRegex(ValueError, "Unknown risk design"):
                load_rule()

    def test_persistent_edge_cooldown_reset_and_primary_priority(self):
        score = np.full(12, 0.4)
        score[6] = np.nan
        score[9] = 0.39
        prior = np.r_[np.nan, score[:-1]]
        primary = np.zeros(12, dtype=bool)
        primary[[2, 5]] = True
        flags = persistent_flags(np.isfinite(score), primary, score, prior, 0.4, 3)
        self.assertEqual(np.flatnonzero(flags).tolist(), [1, 2, 5, 8, 11])
        self.assertEqual(np.flatnonzero(primary).tolist(), [2, 5])
        # A longer gap isolates the reset after missing prior factors.
        flags = persistent_flags(np.isfinite(score), primary, score, prior, 0.4, 10)
        self.assertEqual(np.flatnonzero(flags).tolist(), [1, 2, 5, 8])
        with self.assertRaisesRegex(ValueError, "final period"):
            calibrate([series()], {})

    def test_unscored_year_end_still_sets_cooldown_and_never_uses_outcomes(self):
        s = series()
        s.raw[s.days > TRAIN, :9] = 0.1
        model = {"wind_code": s.code, "measure": s.measure, "feature_version": "guoyuan-daily-v1",
                 "model_version": "b" * 64, "train_end": str(TRAIN), "volatility_95": s.scale(TRAIN)}
        rule = {"coefficients": [0] * 11, "watch": 0.2, "profiles": {"balanced": {"gate": 2.0, "cutoff": .9}}}
        with self.assertRaisesRegex(ValueError, "Unavailable"):
            list(decisions(s, model, rule, "abc", "persistent"))
        rule["persistence"] = {"threshold": 0.5, "gap": 5}
        rows = list(decisions(s, model, rule, "abc", "persistent"))
        triggered = {r["trade_date"]: r["outcome"] for r in rows if r["persistent_reminder"]}
        self.assertIsNone(triggered["2024-12-31"])
        self.assertNotIn("2025-01-01", triggered)
        self.assertIn("2025-01-05", triggered)
        s.future[:] = 0
        replay = list(decisions(s, model, rule, "abc", "persistent"))
        self.assertEqual([r["event_id"] for r in rows], [r["event_id"] for r in replay])

    def test_score_metrics_group_ties_and_ignore_order(self):
        expected = score_metrics([1, 0, 1], [0.8, 0.8, 0.2])
        self.assertAlmostEqual(expected["average_precision"], (0.5 + 2 / 3) / 2)
        self.assertAlmostEqual(expected["brier"], 0.44)
        self.assertEqual(expected, score_metrics([0, 1, 1], [0.8, 0.8, 0.2]))
        self.assertIsNone(score_metrics([0], [0.8])["average_precision"])
        self.assertIsNone(score_metrics([], [])["brier"])

    def test_default_fit_is_unchanged_and_candidates_do_not_use_later_labels(self):
        original = series()
        target = logistic([original], TRAIN)
        np.testing.assert_array_equal(target, logistic([original], TRAIN, l2=10.0, lookback_years=None))
        recent = logistic([original], TRAIN, l2=1.0, lookback_years=1)
        changed = original.future.copy()
        changed[original.days < np.datetime64("2023-01-01")] = 0
        changed[original.days > TRAIN] = 100
        last_train = np.flatnonzero(original.days <= TRAIN)[-5:]
        changed[last_train] = 100
        np.testing.assert_array_equal(
            recent, logistic([replace(original, future=changed)], TRAIN, l2=1.0, lookback_years=1)
        )
        for l2, period in [(0, 5), (np.nan, 5), (1, 0), (1, -1)]:
            with self.assertRaises(ValueError):
                logistic([original], TRAIN, l2=l2, lookback_years=period)
        with self.assertRaisesRegex(ValueError, "Exclude test"):
            select_candidate([original], {})

    def test_model_comparison_requires_identical_observations(self):
        record = {
            "batch_id": "b", "wind_code": "X", "measure": "close", "trade_date": "2025-01-02",
            "model_version": "v1", "outcome": True, "split": "test", "ordinal": 20,
            "balanced": False, "watch": True, "sensitive": False, "precise": False,
        }
        other = {**record, "balanced": True}
        comparison = paired_test([record], [other])
        self.assertEqual(comparison["current"]["hits"], 0)
        self.assertEqual(comparison["alternative"]["hits"], 1)
        with self.assertRaisesRegex(ValueError, "Unpaired"):
            paired_test([record], [{**other, "wind_code": "Y"}])
        with self.assertRaises(ValueError):
            paired_test([record], [])

    def test_factor_order_matches_java_fixture(self):
        changes = np.r_[np.zeros(19), -2.0]
        vol = np.full(20, changes.std(ddof=1))
        x = factors(changes, vol, False)[-1] / 2
        self.assertEqual(len(FEATURES), 10)
        np.testing.assert_allclose(
            x, [1 / np.sqrt(20), 1 / np.sqrt(10), 1 / np.sqrt(5), 1 / np.sqrt(3), 1, 0.2, 0.05, 1, 0.2, 0]
        )
        np.testing.assert_equal(factors(changes, vol, True)[-1, -3:], [0, 0, 1])

    def test_future_labels_never_use_today_or_bridge_invalid_day(self):
        changes = np.array([100.0, 1, 2, 3, 4, 5, 90.0, 100.0])
        ok = np.ones(8, dtype=bool)
        y = forward(changes, ok)
        self.assertAlmostEqual(y[0], np.sqrt(2.5))
        self.assertTrue(np.isnan(y[-5:]).all())
        ok[4] = False
        self.assertTrue(np.isnan(forward(changes, ok)).all())

    def test_split_purges_five_tail_observations(self):
        s = series()
        keep = s.eligible(np.datetime64("2024-01-01"), VALID)
        self.assertEqual(keep.sum(), 361)
        self.assertEqual(str(s.days[keep][-1]), "2024-12-26")
        with self.assertRaisesRegex(ValueError, "test period"):
            out_of_fold([s])

    def test_future_mutation_cannot_change_training_or_previous_scores(self):
        s = series()
        x = s.raw.copy()
        y = s.future.copy()
        x[s.days > TRAIN] = 1e6
        y[s.days >= TRAIN - np.timedelta64(4, "D")] = 1e6
        other = replace(s, raw=x, future=y)
        self.assertEqual(s.scale(TRAIN), other.scale(TRAIN))
        beta = logistic([s], TRAIN)
        self.assertEqual(beta, logistic([other], TRAIN))
        a = scores(s.normalized(s.scale(TRAIN)), beta)["pooled"]
        b = scores(other.normalized(other.scale(TRAIN)), beta)["pooled"]
        np.testing.assert_equal(a[s.days <= TRAIN], b[s.days <= TRAIN])

    def test_warm_previous_day_and_reset_after_gap(self):
        s = series()
        s.ok[101] = False
        _, _, _, values = signals(s, 1.0, np.zeros(11), s.days[100], s.days[108])
        now, prior = values["legacy"]
        self.assertEqual(prior[100], now[99])
        self.assertTrue(np.isnan(prior[102]))

    def test_shock_is_a_distinct_edge_and_not_repeated_while_active(self):
        rows = np.array([[2024, 1, 0.4, 0.1], [2024, 1, 0.6, 0.4], [2024, 0, 0.1, 0.6], [2024, 0, 0.4, 0.1]])
        stats = evaluate(rows, 0.3, np.array([True, False, False, False]))
        self.assertEqual(stats["alerts"]["pooled"]["signals"], 2)
        self.assertEqual(stats["alerts"]["pooled"]["hits"], 1)
        self.assertEqual(stats["active"]["pooled"]["signals"], 3)
        self.assertEqual(counts(np.zeros(4, dtype=bool), rows[:, 1].astype(bool))["precision"], None)

    def test_overlapping_targets_and_gaps(self):
        rows = [
            {"wind_code": code, "ordinal": i, "outcome": True, "alarm": i == 2}
            for code, i in [("A", 1), ("A", 2), ("A", 4), ("B", 5)]
        ]
        self.assertEqual(episode_stats(rows, "alarm"), {"episodes": 3, "covered": 1, "coverage": 1 / 3})

    def test_rule_checksum_and_profile_identity(self):
        self.assertNotEqual(digest("x", "balanced"), digest("x", "precise"))
        with TemporaryDirectory() as work:
            p = Path(work)
            (p / "rule.json").write_text(json.dumps({}), encoding="utf8")
            (p / "rule.sha256").write_text("a" * 64, encoding="ascii")
            with self.assertRaisesRegex(ValueError, "checksum"):
                read_rule(p)

    def test_incremental_coverage_does_not_count_repeats_as_discovery(self):
        rows = [
            {"wind_code": "A", "ordinal": i, "outcome": i not in (3, 7),
             "before": i in (2, 4), "after": i in (0, 1, 2, 3, 4, 5, 8)}
            for i in range(10)
        ]
        rows.append({"wind_code": "B", "ordinal": 10, "outcome": True, "before": False, "after": False})
        self.assertEqual(added_coverage(rows, "before", "after"), {
            "episodes": 4, "before": 2, "after": 3, "new_episodes": 1, "earlier_episodes": 1,
            "observations_gained": 2, "first_day": 3, "extra_signals": 5, "extra_hits": 4,
        })
        rows[4]["after"] = False
        with self.assertRaisesRegex(ValueError, "lost a primary"):
            added_coverage(rows, "before", "after")

    def test_missed_episodes_separate_new_entries_ongoing_watch_and_below_threshold(self):
        rows = [
            {"wind_code": "A", "ordinal": i, "outcome": True, "base": False, "new": False,
             "watch": i in (2, 3, 5), "watch_entry": i == 3}
            for i in (2, 3, 5, 8)
        ]
        result = episode_diagnostics(rows, "base", "new", {}, 1., 3)
        self.assertEqual(result["missed"], {"watch_entry": 1, "ongoing_watch": 1, "below_watch": 1})
        self.assertEqual(sum(result["timing"].values()), 0)

    def test_first_shock_uses_original_window_and_prior_context_even_outside_scoring(self):
        rows, history = [], {}
        # A large change on the label date itself cannot be the first future shock.
        for code, first, offset in [("A", 2, 1), ("B", 2, 2), ("C", 1, 3), ("D", 6, 0), ("E", 5, 0)]:
            for i in range(-3, 7):
                history[code, i] = (float(i in (0, first)), i == -3 and code == "A")
                if 0 <= i <= 3:
                    rows.append({"wind_code": code, "ordinal": i, "outcome": True,
                                 "base": i >= max(offset, 2), "new": i >= offset,
                                 "watch": True, "watch_entry": False})
        del history["E", -2]
        result = episode_diagnostics(rows, "base", "new", history, 1., 3)
        self.assertEqual(result["timing"], {"before": 2, "on": 1, "after": 1, "no_shock": 1})
        self.assertEqual(result["before_with_prior"], 1)
        self.assertEqual(result["prior_unknown"], 1)
        self.assertEqual(result["balanced_before"], 1)
        del history["E", 5]
        with self.assertRaisesRegex(ValueError, "Incomplete shock window"):
            episode_diagnostics(rows, "base", "new", history, 1., 3)

    def test_concentration_drops_whole_groups_on_both_sides_and_skips_unscored_days(self):
        rows = [
            {"month": month, "a": a, "b": b, "outcome": y}
            for month, a, b, y in [
                ("jan", True, True, False), ("jan", False, True, True),
                ("feb", True, True, True), ("feb", False, True, False),
                ("mar", True, True, None),
            ]
        ]
        result = concentration(rows, "a", "b", lambda r: r["month"])
        self.assertEqual(result["groups"], 2)
        self.assertEqual(result["peak"], "jan")
        self.assertEqual(result["peak_extra_hits"], 1)
        self.assertEqual(result["without_peak"], {
            "before_hits": 1, "before_signals": 1, "after_hits": 1, "after_signals": 2,
        })
        self.assertEqual(result["delta_range"]["precision"], [-.5, .5])
        self.assertEqual(result["delta_range"]["recall"], [0., 1.])
        self.assertIsNone(concentration(rows[:2], "a", "b", lambda r: r["month"]))


if __name__ == "__main__":
    unittest.main()
