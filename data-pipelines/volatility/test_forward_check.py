"""Append-only acceptance tests. Times and changes are synthetic."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import onset
import pyarrow as pa
import pyarrow.parquet as pq
from forward_check import SOURCE, append_boundary, checksum, forward, ordered_times
from risk import FEATURES, TRAIN, VALID, VERSION


def table(extra, batch):
    days = np.arange(np.datetime64("2023-07-01"), VALID + np.timedelta64(extra + 1, "D"))
    size = len(days)
    dates = pa.array(days)
    zeros = np.zeros(size)
    times = pa.array(days.astype("datetime64[us]"), type=pa.timestamp("us", tz="UTC"))
    return pa.table({
        "trade_date": dates, "wind_code": ["A"] * size, "batch_id": [batch] * size,
        "feature_version": ["guoyuan-daily-v1"] * size, "measure": ["close"] * size,
        "unit": ["index_points"] * size, "value": np.ones(size),
        "window_status": ["warmup"] * 20 + ["ok"] * (size - 20),
        "return_1d": zeros, "yield_change_1d_bp": zeros, "volatility_20": zeros + .02,
        "available_at": times, "source_available_at": times,
    })


def snapshot(folder, data):
    folder.mkdir(exist_ok=True)
    pq.write_table(data, folder / SOURCE)
    meta = {"files": {SOURCE: {"sha256": checksum(folder / SOURCE)}}}
    (folder / "manifest.json").write_text(json.dumps(meta))


def reference(root):
    snapshot(root / "daily", table(0, "old"))
    rule = {
        "design": "excess-v1", "features": FEATURES, "version": VERSION,
        "train_end": str(TRAIN), "validation_end": str(VALID), "coefficients": [-8] + [0] * 17, "watch": .23,
        "profiles": {name: {"gate": 1., "cutoff": .36} for name in ("balanced", "sensitive", "precise")},
        "persistence": {"threshold": .4, "gap": 3},
        "onset": {"version": onset.VERSION, "coefficients": [0.] * 59, "threshold": .065, "quiet": 3, "gap": 5},
    }
    path = root / "rule"
    path.mkdir()
    (path / "rule.json").write_text(json.dumps(rule))
    sha = checksum(path / "rule.json")
    (path / "rule.sha256").write_text(sha)
    frozen = {"batch_id": "old", "alerts": {"rule_sha256": sha},
              "daily_manifest_sha256": checksum(root / "daily" / "manifest.json")}
    summary = root / "research" / "summary"
    summary.mkdir(parents=True)
    (summary / "research.json").write_text(json.dumps(frozen))
    (summary / "research.sha256").write_text(checksum(summary / "research.json"))


class ForwardCheck(unittest.TestCase):
    def test_no_double_counting_and_cooldown_continues_across_batch_boundary(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            reference(root)
            self.assertEqual(forward(root, root / "daily")["status"], "no_new_dates")
            latest = root / "latest"
            snapshot(latest, table(3, "partial"))
            result = forward(root, latest)
            self.assertEqual(result["status"], "awaiting_labels")
            # Last original alert was Dec 29. The next fires on Jan 3, before a reset clock could fire.
            self.assertEqual(result["unscored_alerts"], 1)
            snapshot(latest, table(8, "later"))
            result = forward(root, latest)
            self.assertEqual((result["status"], result["new_rows"]), ("ordered_times", 8))
            self.assertEqual(result["ordered_input_label_pairs"], 3)
            self.assertEqual(result["study"]["combined"]["eligible"], 3)
            self.assertEqual(result["study"]["combined"]["signals"], 1)
            self.assertEqual(result["unscored_alerts"], 1)
            (root / "research" / "summary" / "research.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "Corrupt research"):
                forward(root, latest)

    def test_backfill_and_batch_reuse_are_rejected(self):
        old = table(0, "old")
        new = table(6, "new")
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            append_boundary(old, new.slice(1))
        with self.assertRaisesRegex(ValueError, "new batch ID"):
            append_boundary(old, table(6, "old"))
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            append_boundary(old, new.set_column(new.schema.get_field_index("value"), "value",
                                                pa.array(np.full(len(new), 5.))))

    def test_unknown_or_late_times_do_not_count_as_ordered_inputs(self):
        new = table(6, "new")
        eligible = np.arange(len(new)) == len(new) - 6
        self.assertEqual(ordered_times(new, eligible), 1)
        for key, index in (("source_available_at", -2), ("available_at", -7), ("available_at", -6)):
            col = new[key].to_pylist()
            for replacement in (None, col[-6] if index == -2 else col[-5]):
                col[index] = replacement
                updated = new.set_column(new.schema.get_field_index(key), key, pa.array(col, type=new[key].type))
                self.assertEqual(ordered_times(updated, eligible), 0)
