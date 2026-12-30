"""Offline contract checks. All inputs are generated in a temporary directory."""

import argparse
import hashlib
import importlib.util
import json
import unittest
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("replay_prepare", ROOT / "data-pipelines/replay/prepare.py")
replay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(replay)


def observation(**fields):
    return {
        "wind_code": "SAMPLE.1",
        "measure": "close",
        "unit": "index_points",
        "trade_date": date(2026, 1, 2),
        "value": Decimal("-1.123456789012"),
        "batch_id": "a" * 64,
        "source_file_id": "b" * 64,
        "source_line": 2,
        **fields,
    }


class PrepareTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.input = self.root / "market_daily.parquet"
        self.args = argparse.Namespace(
            daily_file=self.input, batch_dir=None, dwd_file=None, dictionary=None, models=None, warehouse=None
        )

    def produce(self, rows):
        pq.write_table(pa.Table.from_pylist(rows), self.input)
        summary = replay.prepare(self.args, self.root)
        data = self.root / "observations.ndjson"
        self.assertEqual(summary["sha256"], replay.sha(data))
        self.assertEqual(summary["rows"], len(rows))
        return [json.loads(line) for line in data.read_text(encoding="utf8").splitlines()]

    def test_uses_only_original_fields_and_original_clock(self):
        now = datetime(2026, 1, 10, tzinfo=UTC)
        dirty = {"state": 2, "momentum_20": 0.3, "available_at": now, "imported_at": now}
        rows = self.produce(
            [
                observation(source_available_at=now, **dirty),
                observation(source_available_at=None, trade_date=date(2026, 1, 1), **dirty),
            ]
        )
        self.assertEqual(rows[0]["trade_date"], "2026-01-01")
        self.assertEqual(rows[0]["value"], "-1.123456789012")
        self.assertIsNone(rows[0]["available_at"])
        self.assertEqual(rows[1]["available_at"], "2026-01-10T00:00:00Z")
        self.assertIsNone(rows[0]["model_version"])
        self.assertFalse({"momentum_20", "state", "imported_at"}.intersection(rows[0]))

    def test_optional_news_is_bounded_deterministic_and_preserves_market_hashes(self):
        pq.write_table(pa.Table.from_pylist([observation(), observation(trade_date=date(2026, 1, 5))]), self.input)
        baseline = self.root / "baseline"
        baseline.mkdir()
        original = replay.prepare(self.args, baseline)
        self.assertFalse((baseline / "news.ndjson").exists())
        self.assertNotIn("news_sha256", original)
        self.args.content = self.root / "content.jsonl"
        self.args.content_ids = self.root / "ids.csv"
        self.args.content_ids.write_text("source_type,source_record_key,content_id\nnews,alert,42\n")
        entries = [dict(source_type="news", source_record_key=str(n), content_date="2026-01-02",
                        title="一般资讯", body="普通内容") for n in range(12)]
        entries.extend([
            dict(source_type="news", source_record_key="alert", content_date="2026-01-02",
                 title="SAMPLE.1 暴跌", body="央行加息"),
            dict(source_type="x_post", source_record_key="weekend", content_date="2026-01-04", title="降息"),
            dict(source_type="news", source_record_key="outside", content_date="2026-01-06", title="闪崩"),
        ])
        summaries = []
        for index, ordered in enumerate((entries, list(reversed(entries)))):
            self.args.content.write_text("\n".join(map(json.dumps, ordered)), encoding="utf8")
            folder = self.root / f"feed{index}"
            folder.mkdir()
            summaries.append(replay.prepare(self.args, folder))
            data = folder / "news.ndjson"
            self.assertEqual(summaries[-1]["news_sha256"], replay.sha(data))
        self.assertEqual(*summaries)
        for key, value in original.items():
            self.assertEqual(summaries[0][key], value)
        events = [json.loads(line) for line in data.read_text().splitlines()]
        self.assertEqual(len(events), 9)
        self.assertEqual(summaries[0]["news_alert_count"], 2)
        alert = next(event for event in events if event["source_record_key"] == "alert")
        self.assertEqual((alert["alert_level"], alert["sentiment"], alert["wind_codes"], alert["content_id"]),
                         ("high", "strong_negative", ["SAMPLE.1"], "42"))
        self.assertEqual(events[-1]["trade_date"], "2026-01-05")
        self.assertTrue(all(event["replay"] and len(event["event_id"]) == 64 for event in events))

    def test_numeric_id_and_binary_hashes(self):
        key = 2**63 + 7
        self.args.daily_file, self.args.dwd_file = None, self.input
        self.args.dictionary = self.root / "dim_asset.csv"
        self.args.dictionary.write_text(
            f"asset_id,wind_code,measure,unit\n{key},SAMPLE.1,yield,percent\n", encoding="utf8"
        )
        obs = observation(
            asset_id=pa.scalar(key, type=pa.uint64()),
            measure="yield",
            batch_id=b"a" * 64,
            source_file_id=b"b" * 64,
            imported_at=datetime(2026, 1, 10, tzinfo=UTC),
        )
        del obs["unit"], obs["wind_code"]
        [row] = self.produce([obs])
        self.assertEqual((row["wind_code"], row["unit"], row["batch_id"]), ("SAMPLE.1", "percent", "a" * 64))
        self.assertIsNone(row["available_at"])

    def test_duplicate_observation_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.produce([observation(), observation()])

    def test_mixed_batches_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "one resolved batch"):
            self.produce([observation(), observation(wind_code="OTHER", batch_id="f" * 64)])

    def test_signed_close_does_not_authorize_percent(self):
        with self.assertRaisesRegex(ValueError, "measure or unit"):
            self.produce([observation(unit="percent")])

    def test_damaged_model_cannot_be_published(self):
        self.args.models = self.root / "models.json"
        model = {
            "wind_code": "SAMPLE.1",
            "measure": "close",
            "unit": "index_points",
            "algorithm": "daily-pca-kmeans-v1",
            "model_version": "f" * 64,
            "feature_version": "guoyuan-daily-v1",
        }
        self.args.models.write_text(json.dumps({"SAMPLE.1": model}), encoding="utf8")
        with self.assertRaisesRegex(ValueError, "damaged model"):
            self.produce([observation()])

    def test_v1_manifest_and_file_hashes(self):
        source = {
            "asset_id": "SAMPLE.1",
            "name": "sample.csv",
            "display_name": "示例",
            "calendar": "demo",
            "measure": "close",
            "source_file_id": "b" * 64,
        }
        manifest = {
            "dataset": "market_daily",
            "schema_version": 1,
            "adapter_version": 1,
            "catalog_sha256": "c" * 64,
            "sources": [source],
        }
        batch = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()
        source.update(input_rows=1, accepted_rows=1, duplicate_rows=0, rejected_rows=0)
        obs = observation(batch_id=batch, asset_id="SAMPLE.1")
        del obs["wind_code"]
        pq.write_table(pa.Table.from_pylist([obs]), self.input)
        rejected = self.root / "rejects.jsonl"
        rejected.write_bytes(b"")
        manifest.update(batch_id=batch, files={p.name: replay.sha(p) for p in [self.input, rejected]})
        path = self.root / "manifest.json"
        path.write_text(json.dumps(manifest), encoding="utf8")
        self.args.batch_dir, self.args.daily_file = self.root, None
        self.assertEqual(replay.prepare(self.args, self.root)["batch_id"], batch)
        source["input_rows"] = 5
        path.write_text(json.dumps(manifest), encoding="utf8")
        with self.assertRaisesRegex(ValueError, "Unbalanced"):
            replay.load_batch(self.root)
        rejected.write_bytes(b"{}\n")
        with self.assertRaisesRegex(ValueError, "Bad checksum"):
            replay.load_batch(self.root)


if __name__ == "__main__":
    unittest.main()
