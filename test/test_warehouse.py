"""Small synthetic package covering both task-two entry points on Unicode paths."""

import hashlib
import json
import subprocess
import sys
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.parquet as pq

PIPELINES = Path(__file__).resolve().parents[1] / "data-pipelines"
sys.path.insert(0, str(PIPELINES))
from ingest.history_manifest import digest, identifier, json_bytes, source_object_key
from ingest.warehouse import Warehouse
from modeling.regime.inputs import artifact_path


class PackageTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root = self.base / "清洗 数据"
        self.root.mkdir()
        self.datasets = []
        code = "TEST.SH"
        day = date(2024, 1, 2)
        indicator_day = date(2024, 1, 3)
        source = self.file("ods/行情/示例.csv", "date,close\n2024-01-02,12.34\n")
        sha = source["sha256"]
        source.update(source_name="行情/示例.csv", object_key=source_object_key("行情/示例.csv", sha))
        market = self.dataset(
            "dwd_asset_daily",
            "dim_asset",
            "wind_code,name,measure,unit\nTEST.SH,示例,close,index_points\n",
            {
                "wind_code": code,
                "trade_date": day,
                "value": Decimal("12.34"),
                "measure": "close",
                "source_line": 2,
                "source_file_id": sha,
            },
            self.file(
                "audit/market_quality.csv",
                "wind_code,source_line,date,value,action,reason\nTEST.SH,2,2024-01-02,12.34,review,sample\n",
            ),
        )
        market["sources"] = [source]
        market["counts"]["files"] = [{"wind_code": code, "accepted": 1, "source_file_id": sha}]
        self.dataset(
            "dwd_indicator_value",
            "dim_indicator",
            "indicator_code,frequency,unit\ncommodity_futures_turnover,daily,万亿元\n",
            {
                "indicator_code": "commodity_futures_turnover",
                "observation_date": indicator_day,
                "value": Decimal("1.5"),
                "source_file_id": sha,
                "source_row": 2,
                "source_column": "B",
                "source_sheet": "表一",
            },
            self.file(
                "audit/indicator_quality.csv",
                "indicator_code,accepted,conflict,rejected,source_file_id\n"
                f"commodity_futures_turnover,1,0,0,{sha}\n",
            ),
        )
        self.dataset(
            "dwd_calendar_release", "dim_indicator_definition", "series_code\nX\n", {"series_code": "X"}
        )
        self.seal()

    def file(self, name, text=None):
        path = self.root / name
        if text is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf8")
        return {"path": name, "sha256": digest(path), "bytes": path.stat().st_size}

    def dataset(self, name, table, csv, row, *audit):
        path = name + ".parquet"
        pq.write_table(pa.Table.from_pylist([row]), self.root / path)
        entry = {
            "dataset": name,
            "facts": dict(self.file(path), rows=1),
            "dictionary": dict(self.file(table + ".csv", csv), table=table, rows=1),
            "counts": {"accepted": 1},
            "sources": [],
            "audit": list(audit),
        }
        self.datasets.append(entry)
        return entry

    def seal(self):
        for dataset in self.datasets:
            dataset.pop("batch_id", None)
            dataset["batch_id"] = identifier(dict(schema_version=2, **dataset))
        package = {"schema_version": 2, "datasets": self.datasets}
        self.package_id = identifier(package)
        (self.root / "manifest.json").write_bytes(json_bytes(dict(package, package_id=self.package_id)))

    def test_offline_and_stream_share_batch_and_source(self):
        daily, feed = self.base / "离线结果", self.base / "回放"
        for script, target in [("modeling/build.py", daily), ("replay/prepare.py", feed)]:
            subprocess.run(
                [sys.executable, PIPELINES / script, "--warehouse", self.root, "--output", target],
                check=True,
                stdout=subprocess.PIPE,
            )
        [row] = pq.read_table(daily / "dws_asset_daily.parquet").to_pylist()
        messages = [json.loads(line) for line in (feed / "observations.ndjson").read_text().splitlines()]
        [message] = messages
        for field in ("wind_code", "batch_id", "measure", "unit", "source_file_id", "source_line"):
            self.assertEqual(row[field], message[field])
        self.assertEqual(row["batch_id"], self.datasets[0]["batch_id"])
        self.assertIsNone(row["asset_id"])
        self.assertEqual(message["kind"], "asset")
        self.assertIsNone(message["available_at"])
        self.assertEqual(row["audit"], "review:sample")
        self.assertEqual(Decimal(message["value"]), row["value"])
        self.assertEqual(message["display_name"], "示例")
        self.assertNotIn("momentum_20", message)
        self.assertNotIn("turnover", message)
        indicators = [
            json.loads(line) for line in (feed / "indicators.ndjson").read_text().splitlines()
        ]
        [indicator] = indicators
        self.assertEqual(indicator["kind"], "market_indicator")
        self.assertEqual(indicator["indicator_code"], "commodity_futures_turnover")
        self.assertEqual(indicator["observation_date"], "2024-01-03")
        self.assertEqual(Decimal(indicator["value"]), Decimal("1.5"))
        self.assertEqual(indicator["batch_id"], self.datasets[1]["batch_id"])
        self.assertIsNone(indicator["available_at"])
        summary = json.loads((feed / "input.json").read_bytes())
        self.assertEqual(summary["turnover_rows"], 1)
        self.assertEqual(summary["indicator_rows"], 1)
        self.assertEqual(json.loads((feed / "input.json").read_bytes())["package_id"], self.package_id)
        self.assertEqual(
            pq.read_table(daily / "dws_commodity_liquidity.parquet")["turnover_trillion"][0].as_py(), 1.5
        )

    def test_long_unicode_path_with_frozen_model_and_relative_output(self):
        model = {
            "wind_code": "TEST.SH",
            "measure": "close",
            "unit": "index_points",
            "algorithm": "daily-pca-kmeans-v1",
            "feature_version": "guoyuan-daily-v1",
        }
        payload = json.dumps(model, sort_keys=True, separators=(",", ":")).encode()
        version = hashlib.sha256(payload).hexdigest()
        source = self.base / "models.json"
        source.write_text(json.dumps({"TEST.SH": dict(model, model_version=version)}), encoding="utf8")
        parent = self.base
        while len(str(parent)) < 194:
            parent /= "嵌套目录 with spaces"
        model_path = parent / "回放" / "models" / (version + ".json")
        self.assertGreater(len(str(model_path)), 260)
        args = [
            sys.executable,
            PIPELINES / "replay/prepare.py",
            "--warehouse",
            self.root,
            "--models",
            source,
            "--output",
            (parent / "回放").relative_to(self.base),
        ]
        subprocess.run(args, cwd=self.base, check=True, stdout=subprocess.PIPE)
        try:
            self.assertEqual(artifact_path(model_path).read_bytes(), payload)
            again = subprocess.run(args, cwd=self.base, capture_output=True, check=False)
            self.assertNotEqual(again.returncode, 0)
            self.assertIn(b"Choose a new output directory", again.stderr)
            self.assertEqual(artifact_path(model_path).read_bytes(), payload)
        finally:
            # Let TemporaryDirectory clean up only short paths on legacy Windows hosts.
            artifact_path(model_path).unlink(missing_ok=True)

    def test_unrelated_dataset_corruption_is_detected(self):
        (self.root / "dwd_calendar_release.parquet").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Checksum"):
            Warehouse(self.root)

    def test_resealed_but_inconsistent_counts_are_rejected(self):
        self.datasets[0]["counts"]["files"][0]["accepted"] = 2
        self.seal()
        with self.assertRaisesRegex(ValueError, "Market observations"):
            Warehouse(self.root).market()

    def test_resealed_unknown_source_is_rejected(self):
        self.datasets[0]["counts"]["files"][0]["source_file_id"] = "0" * 64
        self.seal()
        with self.assertRaisesRegex(ValueError, "inconsistent market sources"):
            Warehouse(self.root).market()
