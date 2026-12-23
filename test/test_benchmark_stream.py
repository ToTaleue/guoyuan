"""Benchmark preconditions and reported timing boundaries."""

import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from benchmark_stream import summary, wait_for_replay


class BenchmarkTest(unittest.TestCase):
    @patch("benchmark_stream.time.sleep")
    def test_wait_for_first_checkpoint_on_empty_topic(self, sleep):
        empty = {"reachable": True, "end": 0}
        reader = Mock(side_effect=[
            TimeoutError(),
            {"kafka": {"reachable": False, "end": None}, "flink": {"state": "UNKNOWN"}},
            {"kafka": empty, "flink": {"state": "RUNNING", "checkpoints": 0}},
            {"kafka": empty, "flink": {"state": "RUNNING", "checkpoints": 1}},
        ])
        wait_for_replay(reader)
        self.assertEqual(sleep.call_count, 3)

    def test_fail_closed_without_replaying(self):
        with self.assertRaisesRegex(RuntimeError, "nonempty Kafka"):
            wait_for_replay(lambda: {"kafka": {"end": 1}}, timeout=0)
        with self.assertRaisesRegex(RuntimeError, "first Flink checkpoint"):
            wait_for_replay(lambda: {"kafka": {"end": 0}, "flink": {"state": "WAITING"}}, timeout=0)

    def test_first_and_tail_samples(self):
        self.assertIsNone(summary([]))
        timings = summary(range(-1, 99))
        self.assertEqual((timings["samples"], timings["negative"]), (100, 1))
        self.assertEqual((timings["p95_ms"], timings["p99_ms"]), (93, 97))
