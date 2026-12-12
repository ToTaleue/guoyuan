"""The archive must not combine a valid snapshot with a different DWS export."""

import io
import json
import unittest
from datetime import UTC, date, datetime
from decimal import Decimal

import pyarrow as pa
from archive import aligned


class AlignmentTest(unittest.TestCase):
    def setUp(self):
        self.row = {
            "wind_code": "A",
            "trade_date": "2024-01-02",
            "batch_id": "a" * 64,
            "source_file_id": "b" * 64,
            "measure": "close",
            "unit": "index_points",
            "source_line": 2,
            "revision": 0,
            "value": "900719925474.000000000001",
            "available_at": "2024-01-02T08:30:00Z",
        }

        def reference(code):
            return {
                **self.row,
                "wind_code": code,
                "trade_date": date(2024, 1, 2),
                "value": Decimal(self.row["value"]),
                "source_available_at": datetime(2024, 1, 2, 8, 30, tzinfo=UTC),
            }

        self.table = pa.Table.from_pylist([reference("A"), reference("B")])
        self.b = {**self.row, "wind_code": "B"}

    def compare(self, *rows):
        stream = io.StringIO("\n".join(json.dumps(r) for r in rows))
        return list(aligned(stream, self.table))

    def test_numeric_id_order_within_day(self):
        self.assertEqual(self.compare(self.b, self.row), [self.row, self.b])

    def test_rejects_content_changes_even_if_batch_and_count_match(self):
        for k, value in {
            "value": "900719925474.000000000002",
            "trade_date": "2024-01-01",
            "source_line": 3,
            "source_file_id": "c" * 64,
            "available_at": None,
            "unit": "percent",
            "measure": "yield",
            "revision": 1,
        }.items():
            with self.subTest(field=k), self.assertRaises(ValueError):
                self.compare({**self.row, k: value}, self.b)

    def test_rejects_duplicates_extras_and_gaps(self):
        for rows in ([self.row, self.row], [self.b, self.row, self.row], [self.row], []):
            with self.subTest(size=len(rows)), self.assertRaises(ValueError):
                self.compare(*rows)
