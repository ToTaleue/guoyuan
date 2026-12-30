"""Quiet ranking, bounded daily review and separation from official notifications."""

import csv
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

import calm
import calm_review as review
import numpy as np
import onset
from compare_calm import alternate
from risk import TRAIN
from test_onset import track
from test_volatility import series

RULE = {
    "profiles": {"balanced": {"gate": 1.}}, "watch": .23,
    "onset": {"threshold": .065, "quiet": 3, "gap": 5},
}


def ranked(code="A"):
    t = track()
    t.block.code = code
    t.score[:] = .02
    t.block.likelihood[:] = .10
    return calm.Ranked(t, np.zeros_like(t.score), np.ones_like(t.score, dtype=int))


class CalmTest(unittest.TestCase):
    def test_prior_panel_excludes_self_same_day_stale_and_invalid_sources(self):
        a = series()
        i = np.searchsorted(a.days, TRAIN) + 5
        b = replace(a, code="B", raw=a.raw.copy(), ok=a.ok.copy())
        b.raw[i - 1, 4] = 3 * b.scale(TRAIN)
        features, n = calm.Market([a, b], TRAIN).context(a)
        self.assertEqual(n[i], 1)
        self.assertAlmostEqual(features[i, 0], np.log1p(3))
        self.assertAlmostEqual(features[i, -2], np.log1p(3))
        self.assertEqual(list(features[i, 4:6]), [1, 1])
        b.raw[i:] *= 8
        newer, _ = calm.Market([a, b], TRAIN).context(a)
        np.testing.assert_equal(features[:i + 1], newer[:i + 1])
        b.ok[i - 1] = False
        missing, n = calm.Market([a, b], TRAIN).context(a)
        self.assertEqual(n[i], 0)
        np.testing.assert_equal(missing[i], [0.] * 10 + [1.])
        b.ok[i - 1] = True
        b = replace(b, raw=b.raw[:i], days=b.days[:i], future=b.future[:i], ok=b.ok[:i])
        _, n = calm.Market([a, b], TRAIN).context(a)
        self.assertEqual(n[i + 4:i + 6].tolist(), [1, 0])
        with self.assertRaisesRegex(ValueError, "single batch"):
            calm.Market([a, replace(b, batch="other")], TRAIN)

    def test_model_purges_boundary_targets_and_freezes_only_the_training_prefix(self):
        s = series()
        original = onset.fit([s], TRAIN)
        rule = {"onset": {"coefficients": original}}
        with self.assertRaisesRegex(ValueError, "post-training"):
            calm.freeze([s], rule, "baseline")
        i = np.searchsorted(s.days, TRAIN, side="right")
        short = replace(s, raw=s.raw[:i], days=s.days[:i], ok=s.ok[:i], future=s.future[:i])
        config = calm.freeze([short], rule, "baseline")
        calm.validate(config, "baseline")
        with self.assertRaisesRegex(ValueError, "version"):
            calm.validate(config, "other")
        with self.assertRaisesRegex(ValueError, "coefficients"):
            calm.validate({**config, "coefficients": [float("nan")] * calm.WIDTH}, "baseline")
        s.raw[i:] *= 10
        s.future[i - 5:] = 1.e6
        self.assertEqual(calm.fit([s], TRAIN, original), config["coefficients"])
        np.testing.assert_allclose(calm.trailing(np.arange(4), 3), [0, 1/3, 1, 2])

    def test_low_includes_boundary_but_quiet_and_review_thresholds_are_strict(self):
        a = ranked()
        t = a.track
        t.score[4] = RULE["onset"]["threshold"]
        t.block.shock[5] = 1.
        a.score[4] = calm.LIMITS["joint"]
        a.score[5:10] = .8
        [q] = review.replay([a], RULE)
        self.assertTrue(q.low[4] and q.quiet[4])
        self.assertFalse(q.quiet[5:9].any())
        self.assertEqual(np.flatnonzero(q.picks["joint"]).tolist(), [9])
        self.assertFalse(q.notices.any())
        self.assertEqual(np.flatnonzero(q.picks["onset"]).tolist(), [4])

    def test_one_slot_per_day_ties_by_code_and_skips_cooling_winner(self):
        a, b = ranked("A"), ranked("B")
        a.score[[4, 5, 9]] = .3
        b.score[[4, 5, 9, 10]] = [.3, .2, .9, .3]
        qs = review.replay([b, a], RULE)
        self.assertEqual(np.flatnonzero(qs[0].picks["joint"]).tolist(), [5, 10])
        self.assertEqual(np.flatnonzero(qs[1].picks["joint"]).tolist(), [4, 9])
        # Neither outcome nor label maturity can decide admission, even for the last observation.
        a.track.block.truth[:] = True
        a.track.block.eligible[:] = False
        a.score[-1] = .9
        x, y = review.replay([a, b], RULE)
        np.testing.assert_equal(x.picks["joint"][:-1], qs[1].picks["joint"][:-1])
        np.testing.assert_equal(y.picks["joint"], qs[0].picks["joint"])
        self.assertTrue(x.picks["joint"][-1])
        self.assertFalse(x.notices.any())

    def test_notifications_have_priority_and_quality_gaps_reset_clocks(self):
        a = ranked()
        t = a.track
        t.score[4] = .08
        a.score[4:] = .5
        t.block.valid[10] = False
        t.allowed = onset.ready(t.block.valid, t.baseline, 3)
        [q] = review.replay([a], RULE)
        self.assertEqual(np.flatnonzero(q.notices).tolist(), [4])
        self.assertEqual(np.flatnonzero(q.picks["joint"]).tolist(), [9, 14, 19])
        self.assertFalse(q.ready[10:14].any())

    def test_separate_episodes_costs_exports_and_unresolved_tail(self):
        a = ranked()
        b = a.track.block
        b.truth[5:9] = True
        b.shock[8] = 1.1
        a.score[[6, 14, 23]] = .3
        queues = review.replay([a], RULE)
        outcomes = []
        after = b.days[0] - np.timedelta64(1, "D")
        report = review.summarize(queues, RULE, after, outcomes=outcomes)
        result = report["queues"]["joint"]
        self.assertEqual((result["reviewed"], result["hits"], result["non_hits"], result["pending"]), (2, 1, 1, 1))
        self.assertEqual((result["missed_segments_found"], result["calm_before"]), (1, 1))
        self.assertFalse(report["notifications_enabled"])
        with TemporaryDirectory() as folder:
            path = Path(folder)
            review.export(queues, path, "batch", "sha", after, outcomes)
            with (path / "calm-review.csv").open(encoding="utf-8-sig") as f:
                picks = list(csv.DictReader(f))
            with (path / "calm-outcomes.csv").open(encoding="utf-8-sig") as f:
                audit = list(csv.DictReader(f))
            self.assertEqual(len(picks), 3)
            self.assertEqual([r["trade_date"] for r in picks], [r["trade_date"] for r in audit])
            self.assertTrue({"outcome", "lead", "shock", "found_segment"}.isdisjoint(picks[0]))
            self.assertEqual([r["outcome"] for r in audit], ["1", "0", ""])
            self.assertEqual(audit[0]["lead"], "2")
            self.assertEqual(audit[0]["calm_before"], "1")
        b.truth[:] = False
        self.assertIsNone(review.summarize(queues, RULE, after)["low"]["risk"]["average_precision"])

    def test_alternative_changes_only_onset_candidates(self):
        a = ranked()
        a.score[:4] = [.12, .13, .01, .01]
        a.track.score[:4] = [.02, .02, .07, .071]
        a.track.block.likelihood[:4] = .21
        [other] = alternate([a], .12, .07, .2, 0.)
        self.assertIs(other.baseline, a.track.baseline)
        self.assertIs(other.allowed, a.track.allowed)
        self.assertEqual(list(other.score[:4]), [0, 1, 0, 1])
        self.assertEqual(a.track.score[0], .02)
