import unittest
from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import patch

from compare_equity import EQUITIES, LABELS, VARIANTS, compare, observations, summarize
from regime.features import daily
from regime.inputs import Series


class EquityComparisonTest(unittest.TestCase):
    def test_forward_risk_uses_equal_initial_weights_and_strict_cutoff(self):
        days = list(range(7))
        prices = {c: [100] * len(days) for c in EQUITIES}
        prices[EQUITIES[0]][2] = 92
        prices[EQUITIES[1]][6] = 88
        bear, mixed, bull = LABELS
        labels = {d: (bull, bull) for d in days}
        labels.update({0: (bear, bear), 1: (mixed, bull), 2: (mixed, bear)})
        result = summarize(list(observations(days, prices, labels)))
        self.assertEqual(result["days"], 7)
        self.assertEqual(result["switches"], 3)
        self.assertEqual(result["bear_precision"], 0.5)
        self.assertEqual(result["bear_recall"], 1.0)
        self.assertAlmostEqual(result["macro_recall"], 2 / 3)
        self.assertEqual(result["bear_forward_5d"]["eligible"], 1)
        self.assertAlmostEqual(result["bear_forward_5d"]["mean_min_return"], -0.02)
        self.assertEqual(result["bear_forward_5d"]["rate"], 0)
        self.assertEqual(result["other_forward_5d"]["rate"], 1)

    def test_gap_breaks_switch_and_future_window(self):
        days = list(range(9))
        prices = {c: [100] * len(days) for c in EQUITIES}
        labels = {d: (LABELS[0], LABELS[0 if d < 4 else 2]) for d in days if d != 4}
        result = summarize(list(observations(days, prices, labels)))
        self.assertEqual(result["days"], 8)
        self.assertEqual(result["switches"], 0)
        self.assertIsNone(result["macro_recall"])
        self.assertIsNone(result["bear_forward_5d"]["rate"])
        self.assertIsNone(result["other_forward_5d"]["mean_min_return"])

    def test_expanding_folds_keep_2024_models_for_test_and_exclude_ablations(self):
        dates = [date(2018, 1, 1) + timedelta(days=i) for i in range(90)]
        dates.extend(date(y, 1, i) for y in range(2019, 2026) for i in range(1, 8))
        rows = [
            {
                "trade_date": d,
                "value": Decimal(100 + i),
                "source_file_id": "a" * 64,
                "source_line": i + 2,
                "batch_id": "b" * 64,
            }
            for i, d in enumerate(dates)
        ]
        series = {c: list(daily(Series(c, None, "close", "points", rows))) for c in EQUITIES}

        def train(history, cutoff, *, names):
            self.assertLessEqual(history[-1]["trade_date"], cutoff)
            self.assertLessEqual(cutoff.year, 2023)
            return {"model_version": cutoff.isoformat(), "names": names}

        def infer(model, sample):
            year = sample[0]["trade_date"].year
            self.assertEqual(model["model_version"], f"{min(year - 1, 2023)}-12-31")
            return [{"state": 2, "model_version": model["model_version"]}] * len(sample)

        with patch("compare_equity.fit", side_effect=train) as fit, patch("compare_equity.predict", side_effect=infer):
            report = compare(series)
        self.assertEqual(fit.call_count, 6 * 4 * len(VARIANTS))
        self.assertEqual(set(report["test"]["results"]), {"v1", "equity", "context"})
        self.assertIn("without_correlation", report["validation"]["pooled"])
        self.assertEqual(report["test"]["results"]["context"]["bull_recall"], 1)
        self.assertEqual(len(report["validation"]["years"]), 6)
        for result in report["validation"]["pooled"].values():
            self.assertEqual(result["days"], 42)
            self.assertEqual(result["other_forward_5d"]["eligible"], 12)


if __name__ == "__main__":
    unittest.main()
