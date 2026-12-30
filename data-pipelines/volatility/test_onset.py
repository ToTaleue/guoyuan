"""First-alert model, admission and independent timing checks."""

import unittest
from dataclasses import replace

import numpy as np
import onset
import onset_review as review
from compare_onset import drop, prior
from persistence import Block
from risk import TRAIN, design
from test_volatility import series

RULE = {"profiles": {"balanced": {"gate": 1.0}}, "watch": 0.23}


def track(size=24):
    days = np.datetime64("2024-12-20") + np.arange(size)
    yes = np.ones(size, dtype=bool)
    no = np.zeros(size, dtype=bool)
    level = np.zeros(size)
    block = Block("A", days, yes, yes.copy(), no.copy(), no.copy(), no.copy(), level.copy(), level.copy(), level)
    block.eligible[-5:] = False
    return review.Track(block, no, onset.ready(yes, no, 3), np.zeros(size))


class OnsetTest(unittest.TestCase):
    def test_label_requires_a_real_previous_negative_and_two_complete_windows(self):
        s = series()
        end = s.days[99]
        s.future[:] = 0.0
        s.future[[20, 21, 24, 30, 31, 94, 95]] = 1.1
        s.future[29] = np.nan
        s.ok[19] = False
        i, y = onset.training_rows(s, end, 1.0)
        self.assertEqual(i[y].tolist(), [24, 94])
        self.assertEqual(i[-1], 94)
        self.assertNotIn(20, i)
        self.assertNotIn(30, i)

    def test_training_and_live_scores_ignore_future_mutations(self):
        s = series()
        current = s.days <= TRAIN
        other = replace(s, raw=s.raw.copy(), future=s.future.copy())
        other.raw[~current] *= 9
        other.future[~s.eligible(s.days[0], TRAIN)] = 1e5
        weights = onset.fit([s], TRAIN)
        self.assertEqual(weights, onset.fit([other], TRAIN))
        high = s.scale(TRAIN)
        scores = onset.scores(s, high, weights)
        np.testing.assert_equal(scores[current], onset.scores(other, high, weights)[current])
        self.assertTrue(np.isnan(scores[19]))
        self.assertTrue(np.isfinite(scores[20]))
        with self.assertRaisesRegex(ValueError, "Exclude the test period"):
            review.calibrate([s], {})

    def test_wire_columns_and_change_of_scale(self):
        x = np.array([[1., 0., 2., 4., 3., 6., 13., 0., 0., 1.]])
        prev = np.array([[0., 2., 3., 4., 1., 6., 1., 0., 0., 1.]])
        f = onset.features(x, prev)
        self.assertEqual(f.shape, (1, 59))
        np.testing.assert_equal(f[:, :18], design(x, "excess-v1"))
        self.assertAlmostEqual(f[0, 19], -np.log(3))
        self.assertAlmostEqual(f[0, 24], np.log(11) - np.log(2))
        self.assertAlmostEqual(f[0, 36], np.log(.125 / 1.125))
        np.testing.assert_equal(f[:, 27:36], abs(f[:, 18:27]))
        np.testing.assert_equal(f[:, 43:50], abs(f[:, 36:43]))
        np.testing.assert_equal(f[:, 50:], f[:, 1:10])
        x[0, -1] = 0
        np.testing.assert_equal(onset.features(x, prev)[:, 50:], np.zeros((1, 9)))

    def test_validated_rule_rejects_unsafe_limits_and_bad_weights(self):
        valid = {"version": onset.VERSION, "coefficients": [0.] * 59, "threshold": .065, "quiet": 3, "gap": 5}
        onset.validate(valid)
        for field, value in (("gap", 4), ("quiet", True), ("gap", 61), ("threshold", 1),
                             ("threshold", np.nan), ("coefficients", [1.] * 58),
                             ("coefficients", [np.inf] * 59), ("version", "other")):
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                onset.validate({**valid, field: value})

    def test_contiguous_quiet_days_strict_threshold_independent_gap(self):
        t = track()
        t.block.valid[10] = False
        t.baseline[[4, 19]] = True
        t.allowed = onset.ready(t.block.valid, t.baseline, 3)
        t.score[:] = .5
        t.score[[8, 9]] = .065
        actual = review.extra(t, .065, 5)
        self.assertEqual(np.flatnonzero(actual).tolist(), [3, 14, 23])
        self.assertEqual(np.flatnonzero(actual | t.baseline).tolist(), [3, 4, 14, 19, 23])
        t.score[:] = .8
        self.assertEqual(np.flatnonzero(review.extra(t, .065, 5)).tolist(), [3, 8, 14, 23])

    def test_unscored_decisions_affect_timing_but_never_contribute_hits(self):
        t = track()
        t.block.eligible[:12] = False
        t.score[[11, 12, 16, 23]] = .8
        t.block.truth[:] = True
        r = review.summarize([t], RULE, .5)
        self.assertEqual((r["extra"]["signals"], r["extra"]["hits"]), (1, 1))
        self.assertEqual((r["added"], r["before"], r["no_shock"]), (1, 0, 1))
        t.block.truth[:] = False
        self.assertEqual(r["extra"]["signals"], review.summarize([t], RULE, .5)["extra"]["signals"])

    def test_episode_first_day_earlier_and_fresh_are_distinct(self):
        t = track()
        t.block.truth[[5, 6, 7, 11, 12, 18]] = True
        t.baseline[7] = True
        t.block.shock[[6, 12, 23]] = 1.
        t.score[[5, 12, 18]] = .6
        trace = []
        r = review.summarize([t], RULE, .5, trace=trace)
        self.assertEqual((r["covered"], r["added"], r["earlier"]), (3, 2, 1))
        self.assertEqual((r["same_day"], r["before"], r["first_day"]), (1, 1, 2))
        self.assertEqual((r["fresh_before"], r["calm_before"], r["lead_periods"]), (1, 1, 5))
        self.assertEqual((r["fresh_base"], r["fresh_combined"]), (0, 2))
        self.assertEqual(trace[-1]["shock"], str(t.block.days[23]))
        t.block.shock[18] = 1.
        self.assertEqual(review.summarize([t], RULE, .5)["calm_before"], 0)
        t.block.valid[15] = False
        self.assertEqual(review.summarize([t], RULE, .5)["fresh_before"], 0)

    def test_matched_volume_uses_scores_only_and_does_not_break_ties(self):
        t = track()
        t.block.likelihood[[5, 6, 11, 17]] = [.7, .9, .5, .5]
        control = review.matched_control([t], RULE, 2)
        self.assertEqual(control["extra"]["signals"], 1)
        t.block.truth[:] = True
        self.assertEqual(control["threshold"], review.matched_control([t], RULE, 2)["threshold"])
        self.assertEqual(review.matched_control([t], RULE, 3)["extra"]["signals"], 3)

    def test_scoring_boundary_never_counts_a_continuing_episode_as_fresh(self):
        t = track()
        t.block.eligible[:6] = False
        t.block.truth[5:8] = True
        t.score[6] = .9
        t.block.shock[8] = 1.
        result = review.summarize([t], RULE, .5)
        self.assertEqual((result["added"], result["before"], result["fresh_before"]), (1, 1, 0))

    def test_misses_are_mutually_exclusive_at_episode_level(self):
        t = track()
        t.block.truth[[0, 2, 5, 9, 10]] = True
        t.score[0] = np.nan
        t.score[[2, 5, 7, 10]] = [.7, .5, .7, .7]
        result = review.summarize([t], RULE, .5)
        self.assertEqual(result["missed"], {"unavailable": 1, "below_threshold": 1, "quiet": 1, "cooldown": 1})
        self.assertEqual(result["covered"], 0)

    def test_lagged_market_features_exclude_today_stale_and_incomplete_rows(self):
        dates = np.datetime64("2024-01-01") + np.array([1, 2, 3, 10])
        days = dates[0] + np.array([-1, 0, 1, 2, 7, 8, 9, 10])
        values = np.array([[1., np.nan], [2., 3.], [4., 5.], [6., 7.]])
        block = prior(dates, values, days)
        np.testing.assert_equal(block[:, -1], [1, 1, 1, 0, 0, 1, 1, 0])
        np.testing.assert_equal(block[:, 0], [0, 0, 0, 2, 4, 0, 0, 6])
        values[-1] = 99.
        np.testing.assert_equal(block[:-1], prior(dates, values, days)[:-1])
        np.testing.assert_equal(drop(np.array([.5, .25, .875]), 1), [np.nan, .25, -.625])


if __name__ == "__main__":
    unittest.main()
