import unittest
from datetime import date, timedelta

import numpy as np
from allocation import CODES, inverse, metrics, simulate
from reminders import Block, reminders


class ResearchTests(unittest.TestCase):
    def test_cap_and_budget(self):
        w = inverse(np.diag([1.0e-10, 0.01, 0.04, 0.02]))
        self.assertAlmostEqual(float(sum(w)), 1.0)
        self.assertTrue(np.all((w >= 0) & (w <= 0.45)))
        with self.assertRaises(ValueError):
            inverse(np.diag([0, 1, 1, 1]))

    def test_execution_lag_cost_and_drift(self):
        days = [date(2024, 1, 1) + timedelta(days=i) for i in range(10)]
        cov = {day: np.eye(4) for day in days}
        states = dict.fromkeys(days, "偏多")
        states[days[0]] = "偏空"
        prices = np.full((len(days), 4), 100.0)
        prices[2:, 0] = 120.0
        rows = simulate(days, prices, cov, states, "regime", 5)
        self.assertEqual(rows[0]["signal"], "2024-01-01")
        self.assertEqual(rows[0]["execution"], "2024-01-02")
        self.assertEqual(rows[0]["day"], "2024-01-03")
        self.assertAlmostEqual(rows[0]["cash"], 0.5)
        self.assertAlmostEqual(rows[0]["net_return"], (1 - 0.0005 * 0.5) * 1.025 - 1)
        self.assertAlmostEqual(rows[1][CODES[0]], 0.125 * 1.2 / 1.025)
        self.assertAlmostEqual(rows[1]["turnover"], 0)
        prices[7:] *= 2
        self.assertEqual(rows[:5], simulate(days, prices, cov, states, "regime", 5)[:5])
        self.assertLessEqual(metrics(rows)["max_drawdown"], 0.0)

    def test_reminders_use_only_past_scores_and_never_delete_legacy(self):
        flags = np.zeros(8, dtype=bool)
        flags[3] = True
        day = np.arange(8)
        score = np.array([0.2, 0.6, 0.7, 0.6, 0.6, 0.7, 0.8, 0.7])
        block = Block("A", day, day >= 0, day >= 0, day < 5, flags, flags, score, np.r_[np.nan, score[:-1]], day)
        predicted = reminders(block, 0.5, 3)
        self.assertEqual(np.flatnonzero(predicted).tolist(), [2, 3, 6])
        block.truth = ~block.truth
        np.testing.assert_equal(reminders(block, 0.5, 3), predicted)
        block.likelihood[-2:] = 0
        np.testing.assert_equal(reminders(block, 0.5, 3)[:-2], predicted[:-2])


if __name__ == "__main__":
    unittest.main()
