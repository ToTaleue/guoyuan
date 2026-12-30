"""Causality, exposure units and frozen forward replay for the joint watch."""

import csv
import json
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import compare_shocks as cli
import cross_shock as shock
import numpy as np
from forward_check import SOURCE, checksum
from risk import TRAIN
from test_calm import RULE
from test_forward_check import reference, snapshot, table
from test_onset import track
from test_volatility import series


class CrossShockTest(unittest.TestCase):
    def test_no_self_same_day_or_late_backfill(self):
        s = series()
        end = np.searchsorted(s.days, TRAIN) + 10
        cohort = [replace(s, code=str(j), raw=s.raw.copy(), ok=s.ok.copy()) for j in range(20)]
        for asset in cohort:
            asset.raw[:, 4] = 0.
        groups = {str(i): str(i % 4) for i in range(20)}
        for asset in cohort[:6]:
            asset.raw[end, 4] = asset.scale(TRAIN)
        days = s.days[end:end + 2]
        panel = shock.Panel(cohort, groups, TRAIN)
        self.assertFalse(panel.systemic[end])  # Six shocks, but just two classes with two each.
        cohort[3].raw[end, 4] = 0.
        cohort[6].raw[end, 4] = cohort[6].scale(TRAIN)
        panel = shock.Panel(cohort, groups, TRAIN)
        self.assertTrue(panel.systemic[end])
        lag = panel.context("0", days, True)
        closed = panel.context("0", days, False)
        self.assertEqual(lag[0, 0], 0.)
        self.assertEqual(closed[0, 0], 1 / 4)
        self.assertEqual(closed[0, 4], 4 / 15)
        np.testing.assert_array_equal(lag[1], closed[0])
        cohort[0].raw[end, 4] *= 1000
        cohort[1].raw[end + 1:, 4] = 50.
        updated = shock.Panel(cohort, groups, TRAIN)
        np.testing.assert_equal(updated.context("0", days, True), lag)
        np.testing.assert_equal(updated.context("0", days[:1], False), closed[:1])
        for asset in cohort:
            asset.ok[end + 1:end + 6] = False
        sparse = shock.Panel(cohort, groups, TRAIN)
        stale = sparse.context("0", s.days[end + 5:end + 7], True)
        self.assertEqual(stale[:, 3].tolist(), [0., 1.])
        self.assertFalse(sparse.systemic[end + 2])

    def test_sparse_sessions_do_not_reset_the_five_date_clock(self):
        active = np.ones(16, dtype=bool)
        active[[6, 7]] = False
        hits = np.zeros_like(active)
        hits[[5, 9, 15]] = True
        self.assertEqual(np.flatnonzero(shock.bursts(active, hits)).tolist(), [5, 15])

    def test_future_labels_and_maturity_do_not_select_candidates(self):
        rows = [{"code": c, "date": "2025-04-03", "start": c == "Z", "high": None,
                 **dict.fromkeys(shock.METHODS, .5)} for c in "ZABC"]
        shock.select(rows, {"2025-04-03": {"burst": True}})
        for method in shock.METHODS:
            self.assertEqual([r["code"] for r in rows if r.get("pick_" + method)], list("ABC"))
        self.assertEqual(shock.rate(rows, "high")["pending"], 4)
        self.assertIsNone(shock.ranking([], "start")["lag"]["ap"])

    def test_onset_and_pre_shock_coverage_are_distinct(self):
        t = track()
        t.block.truth[5:11] = True
        t.block.shock[7] = 1.
        labels = shock.outcomes([t], RULE)
        def at(i):
            return labels[str(t.block.days[i]), t.block.code]
        self.assertTrue(at(5)["start"])
        self.assertFalse(at(6)["start"])
        self.assertTrue(at(6)["early"] and at(6)["next_shock"])
        self.assertFalse(at(7)["early"])
        self.assertIsNone(at(-1)["next_shock"])
        self.assertIsNone(at(-3)["start"])
        t.baseline[10] = True
        self.assertFalse(shock.outcomes([t], RULE)[str(t.block.days[6]), t.block.code]["early"])

    def test_no_double_counting_across_different_next_dates_or_partial_groups(self):
        rows = [{"date": "d", "next_day": day, "next_shock": True} for day in ("a", "b")]
        self.assertEqual(shock.joint_days(rows), {"d": False})
        rows.append(dict(rows[0]))
        self.assertEqual(shock.joint_days(rows), {"d": True})
        rows[1]["next_shock"] = None
        self.assertEqual(shock.joint_days(rows), {})

    def test_pair_watch_excludes_systemic_and_target_pressure_but_keeps_pending(self):
        days = {
            "1": {"observed": "A|B", "sources": "A", "systemic": False},
            "2": {"observed": "A|B", "sources": "A|B", "systemic": False},
            "3": {"observed": "A|B", "sources": "A", "systemic": True},
            "4": {"observed": "A|B", "sources": "A", "systemic": False},
        }
        rows = [{"code": code, "date": d, "group": "B", "next_shock": None if d == "4" else True,
                 "next_day": str(int(d) + 1)} for d in days for code in ("x", "y")]
        signals = []
        results = list(shock.transitions(rows, days, {"A", "B"}, signals))
        self.assertEqual([s["date"] for s in signals], ["1", "4"])
        self.assertEqual([s["joint_hit"] for s in signals], [True, None])
        self.assertEqual(results[1]["source_hot_joint_days"], 1)
        self.assertEqual(results[1]["source_hot_pending"], 2)

    def test_tail_settles_only_previously_unscored_targets(self):
        s = series()
        edge = 300
        rows = [{"date": str(s.days[i]), "code": s.code, "group": "X",
                 "next_day": str(s.days[i + 1]), "next_shock": False}
                for i in range(edge - 6, edge + 1)]
        tail = list(cli.previous_tail(rows, [s], {}, s.days[edge - 1]))
        self.assertEqual(len(tail), 5)
        self.assertEqual(sum(r["next_was_pending"] for r in tail), 1)
        self.assertTrue(all(r["high"] is not None for r in tail))
        self.assertIsNone(tail[0]["next_shock"])
        self.assertEqual(tail[-1]["next_day"], str(s.days[edge]))

    def test_training_excludes_post_cutoff_labels_and_inputs(self):
        s = series()
        weights = shock.fit([s], shock.Panel([s], {s.code: "X"}, TRAIN), TRAIN)
        cut = np.searchsorted(s.days, TRAIN, side="right")
        s.raw[cut:] *= 1000
        s.future[cut - 5:] = 1e6
        self.assertEqual(shock.fit([s], shock.Panel([s], {s.code: "X"}, TRAIN), TRAIN), weights)

    def test_forward_no_refit_no_rescore_no_overwrite(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            reference(root, quiet=True)
            mapping = root / "groups.csv"
            mapping.write_text("wind_code,asset_class\nA,one\n")
            frozen = root / "frozen.json"
            frozen.write_text(json.dumps({
                "version": cli.VERSION, "reference": "old", "rule_sha256": checksum(root / "rule/rule.json"),
                "groups": {"A": "one"}, "daily_sha256": checksum(root / "daily" / SOURCE),
                "training_end": str(TRAIN), "weights": {"lag": [0.] * 67, "closed": [0.] * 67},
            }))
            frozen.with_suffix(".sha256").write_text(checksum(frozen))
            with patch.object(shock, "fit", side_effect=AssertionError("refit")):
                same = cli.run(root, mapping, root / "same", root / "daily", frozen)
                self.assertEqual(same["status"], "no_new_dates")
                snapshot(root / "new", table(8, "new"))
                r = cli.run(root, mapping, root / "next", root / "new", frozen)
                self.assertFalse(r["notifications_enabled"])
                self.assertEqual(r["forward"]["rankings"]["start"]["eligible"], 3)
                with (root / "next/forward/candidates.csv").open(encoding="utf-8-sig") as f:
                    rows = list(csv.DictReader(f))
                self.assertEqual(len(rows), 8)
                self.assertFalse(set(cli.LABELS).intersection(rows[0]))
                with self.assertRaisesRegex(ValueError, "new offline"):
                    cli.run(root, mapping, root / "next", root / "new", frozen)
                mapping.write_text("wind_code,asset_class\nA,other\n")
                with self.assertRaisesRegex(ValueError, "mapping"):
                    cli.run(root, mapping, root / "wrong", root / "new", frozen)
                frozen.write_text("{}")
                with self.assertRaisesRegex(ValueError, "Damaged"):
                    cli.run(root, mapping, root / "bad", root / "new", frozen)
