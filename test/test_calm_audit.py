"""Retrospective ranking limits and missed-episode audit."""

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_calm import admit, at_error_limits, missed_stages, stage


def row(i, *, code="A", score=.20, positive=False):
    return {
        "wind_code": code, "ordinal": i, "trade_date": f"2025-01-{i:02d}", "split": "test",
        "outcome": positive, "discovery": False, "low": True, "quiet": True, "available": True,
        "score": score, "risk_score": score, "onset_score": .01, "joint_score": .01,
    }


def trace():
    return {
        "wind_code": "A", "start": "2025-01-05", "last": "2025-01-07", "shock": "2025-01-07",
        "known_start": True, "clear_prior": True, "calm_start": True,
        "discovery": None, "missed_reason": "below_threshold",
    }


def summarize(rows, episode=None):
    seen = {(r["wind_code"], r["ordinal"]): r for r in rows}
    return missed_stages(seen, [episode or trace()], {"episodes": 1, "covered": 0}, 3)


class CalmAuditTest(unittest.TestCase):
    def test_error_limits_include_entire_tied_groups_or_none(self):
        budget = at_error_limits(np.array([True, True, False, False]), np.array([.8, .6, .6, .6]), [0, 1, 2])
        self.assertEqual(budget[1], {"hits": 1, "non_hits": 0})
        self.assertEqual(budget[2], {"hits": 2, "non_hits": 2})
        self.assertEqual(at_error_limits(np.array([], bool), np.array([]))[25], {"hits": 0, "non_hits": 0})

    def test_cooldown_and_lost_daily_slot_have_different_reasons(self):
        a, b, c = row(2), row(3), row(3, code="B", score=.19)
        d = row(3, code="C", score=.17)
        rows = [d, c, b, a]
        picked = admit(rows, {(r["wind_code"], r["ordinal"]): r for r in rows}, 5)
        self.assertEqual(sorted(picked), [("2025-01-02", "A", "risk"), ("2025-01-03", "B", "risk")])
        self.assertEqual(stage([b], "risk"), "cooldown")
        self.assertEqual(stage([d], "risk"), "daily_limit")
        self.assertEqual(stage([a, b], "risk"), "picked")

    def test_same_day_shock_is_too_late_and_prior_review_removes_early_credit(self):
        rows = [row(i, score=.02 if i < 7 else .3, positive=True) for i in (5, 6, 7)]
        rows[-1].update(risk_above=True, risk_cooled=True, risk_picked=True)
        counts, [case] = summarize(rows)
        self.assertEqual(counts["risk"]["picked"], 1)
        self.assertEqual(case["risk_before"], "below_limit")
        self.assertEqual(case["risk_day"], "2025-01-07")
        self.assertIsNone(case["joint_day"])
        self.assertEqual(case["candidates_before"], 2)
        self.assertEqual(case["peak_risk_day"], "2025-01-05")
        self.assertEqual(case["peak_risk"], .02)
        earlier = {**trace(), "shock": "2025-01-08"}
        self.assertEqual(summarize(rows, earlier)[0]["risk"]["calm_before"], 1)
        prior = row(2)
        prior.update(risk_picked=True, split="validation")
        counts, [case] = summarize([prior, *rows], earlier)
        self.assertEqual(case["risk_before"], "prior_review")
        self.assertEqual(counts["risk"]["calm_before"], 0)
        for change in ({"known_start": False}, {"shock": None}, {"calm_start": False}, {"clear_prior": False}):
            _, [case] = summarize(rows, {**earlier, **change})
            self.assertEqual(case["risk_before"], "not_applicable")
            self.assertIsNone(case["peak_risk"])

    def test_wrong_reference_end_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "missed interval"):
            summarize([row(5, positive=True)])
