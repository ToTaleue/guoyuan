"""Bound local catalog changes and guard audit text before invoking Compose."""

import sys
import unittest
from argparse import Namespace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deploy.manage_features import statement


class ListingTest(unittest.TestCase):
    def query(self, **override):
        defaults = {
            "project": "gy-test", "action": "retire", "version": "guoyuan-indicators-v1",
            "key": "ema_12", "actor": "qa", "reason": "", "if_revision": 0,
        }
        return statement(Namespace(**{**defaults, **override}))

    def test_requires_exact_identity(self):
        for invalid in ({"version": None}, {"key": None}, {"key": "%"}, {"version": "v1'"},
                        {"actor": "\t"}, {"reason": "x" * 257}, {"if_revision": -1}, {"project": "-x"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.query(**invalid)

    def test_serializes_and_records_only_actual_changes(self):
        sql = self.query(reason="引用 'qa' 与中文")
        self.assertNotIn("引用", sql)
        self.assertIn("引用 'qa' 与中文".encode().hex(), sql)
        self.assertLess(sql.index("FOR UPDATE"), sql.index("MAX(revision)"))
        self.assertIn("@revision=0", sql)
        self.assertEqual(2, sql.count("AND @allowed AND listed<>0"))
        self.assertIn("COMMIT;", sql)
        self.assertIn("AND @allowed AND listed<>1", self.query(action="publish", if_revision=None))

    def test_reads_never_update_or_lock(self):
        for name in ("list", "history"):
            sql = self.query(action=name, key=None, version=None)
            self.assertTrue(sql.startswith("SELECT"))
            self.assertNotIn("UPDATE", sql)
