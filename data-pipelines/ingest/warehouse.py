"""Read a verified, pre-import history package without assigning database IDs."""

from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from .history_manifest import csv_rows, read_manifest


class Warehouse:
    def __init__(self, root):
        self.root = Path(root).resolve()
        manifest = read_manifest(self.root)
        self.package_id = manifest["package_id"]
        self.datasets = {d["dataset"]: d for d in manifest["datasets"]}

    def path(self, dataset, field):
        return self.root / self.datasets[dataset][field]["path"]

    def audit(self, dataset, name):
        matches = [
            entry["path"] for entry in self.datasets[dataset]["audit"] if Path(entry["path"]).name == name
        ]
        if len(matches) != 1:
            raise ValueError(f"{dataset}: expected one audited {name}")
        return self.root / matches[0]

    def market(self):
        name = "dwd_asset_daily"
        dataset = self.datasets[name]
        catalog = {}
        for item in csv_rows(self.path(name, "dictionary")):
            code = item["wind_code"]
            if not code or code in catalog:
                raise ValueError(f"Invalid or duplicate Wind code: {code}")
            catalog[code] = item
        sources = {item["sha256"] for item in dataset["sources"]}
        expected = {}
        for entry in dataset["counts"]["files"]:
            code, source = entry["wind_code"], entry["source_file_id"]
            if code not in catalog or "source_file_id" in catalog[code] or source not in sources:
                raise ValueError(f"{code}: inconsistent market sources")
            item = catalog[code]
            item["source_file_id"] = source
            expected[code, item["measure"], source] = entry["accepted"]
        table = pq.read_table(self.path(name, "facts"))
        keys = ["wind_code", "measure", "source_file_id"]
        counts = table.group_by(keys).aggregate([([], "count_all")])
        actual = {
            (r["wind_code"], r["measure"], r["source_file_id"]): r["count_all"] for r in counts.to_pylist()
        }
        if len(expected) != len(catalog) or actual != expected:
            raise ValueError("Market observations differ from manifest or dictionary")
        if "batch_id" in table.column_names:
            raise ValueError("Expected packaged observations without internal batch column")
        table = table.append_column("batch_id", pa.repeat(dataset["batch_id"], len(table)))
        return table, catalog
