# /// script
# requires-python = ">=3.12"
# dependencies = ["pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Prepare one sealed historical input for the Java Kafka producer. No calculated features are sent."""

import argparse
import csv
import hashlib
import json
import re
import shutil
import sys
import uuid
from datetime import UTC, date
from decimal import Decimal
from pathlib import Path

import pyarrow.compute as pc
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from collectors.replay_news import export_news
from ingest.warehouse import Warehouse
from modeling.regime.inputs import TURNOVER, artifact_path, turnover_observations


def check(value, why):
    if not value:
        raise ValueError(why)


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def digest(value):
    if isinstance(value, bytes):
        value = value.decode("ascii")
    check(isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value), "Invalid source identifier")
    return value


def load_batch(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf8"))
    check(
        (manifest["dataset"], manifest["schema_version"], manifest["adapter_version"])
        == ("market_daily", 1, 1),
        "Expected market_daily v1",
    )
    for name in ("market_daily.parquet", "rejects.jsonl"):
        check(sha(directory / name) == manifest["files"][name], f"Bad checksum {name}")
    identity = {k: manifest[k] for k in ("dataset", "schema_version", "adapter_version", "catalog_sha256")}
    fields = ("asset_id", "name", "display_name", "calendar", "measure", "source_file_id")
    identity["sources"] = [{k: s[k] for k in fields} for s in manifest["sources"]]
    check(
        hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest() == manifest["batch_id"],
        "Bad batch identity",
    )
    digest(manifest["catalog_sha256"])
    for entry in manifest["sources"]:
        digest(entry["source_file_id"])
        parts = [entry[key] for key in ("accepted_rows", "duplicate_rows", "rejected_rows")]
        check(
            all(type(n) is int and n >= 0 for n in parts) and sum(parts) == entry["input_rows"],
            "Unbalanced source counts",
        )
    with (directory / "rejects.jsonl").open("rb") as rejected:
        check(
            sum(1 for _ in rejected) == sum(item["rejected_rows"] for item in manifest["sources"]),
            "Manifest rejection counts differ",
        )
    catalog = {entry["asset_id"]: entry for entry in manifest["sources"]}
    check(len(catalog) == len(manifest["sources"]), "Duplicate asset in manifest")
    return directory / "market_daily.parquet", catalog, manifest["batch_id"]


def export_model(model, code, measure, unit, folder):
    check(
        model["wind_code"] == code
        and model["measure"] == measure
        and model["unit"] == unit
        and model["algorithm"] == "daily-pca-kmeans-v1"
        and model["feature_version"] == "guoyuan-daily-v1",
        f"{code} incompatible model",
    )
    baseline = {k: v for k, v in model.items() if k != "model_version"}
    data = json.dumps(
        baseline, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")
    ).encode()
    version = hashlib.sha256(data).hexdigest()
    check(version == model["model_version"], f"{code} damaged model")
    (folder / (version + ".json")).write_bytes(data)
    return version


def prepare(args, target):
    (target / "models").mkdir()
    models = json.loads(artifact_path(args.models).read_text(encoding="utf8")) if args.models else {}
    expected = None
    warehouse = None
    turnover = {}
    if args.warehouse:
        warehouse = Warehouse(args.warehouse)
        table, catalog = warehouse.market()
        turnover = turnover_observations(None, warehouse=warehouse)
        expected = warehouse.datasets["dwd_asset_daily"]["batch_id"]
        key = "wind_code"
    elif args.batch_dir:
        path, catalog, expected = load_batch(args.batch_dir)
        key = "asset_id"
    else:
        path = args.daily_file or args.dwd_file
        key = "wind_code" if args.daily_file else "asset_id"
        catalog = {}
        if args.dictionary:
            with args.dictionary.open(encoding="utf-8-sig", newline="") as f:
                for item in csv.DictReader(f):
                    code = item[key]
                    check(code and code not in catalog, "Invalid or duplicate dictionary key")
                    catalog[code] = item
            check(catalog, "Empty asset dictionary")
            check(len({v["wind_code"] for v in catalog.values()}) == len(catalog), "Duplicate Wind code")
    check(not args.dwd_file or catalog, "DWD requires an asset dictionary")
    time_field = "source_available_at" if args.daily_file else "available_at"
    if warehouse is None:
        source = pq.ParquetFile(path)
        # Use only source values, even when the input is a DWS snapshot for parity testing.
        columns = [key, "trade_date", "measure", "value", "source_file_id", "source_line", "batch_id"]
        columns.extend(c for c in ("unit", time_field) if c in source.schema_arrow.names)
        table = source.read(columns=columns)
    check(len(table) > 0, "Empty snapshot")
    order = pc.sort_indices(table, sort_keys=[("trade_date", "ascending"), (key, "ascending")])
    last, versions, counts, identities = {}, {}, {}, {}
    days = set()
    with (target / "observations.ndjson").open("w", encoding="utf8", newline="\n") as out:
        for batch in table.take(order).to_batches(max_chunksize=8192):
            for row in batch.to_pylist():
                raw_id = row[key]
                if args.dwd_file:
                    check(type(raw_id) is int and 0 < raw_id < 2**64, "Expected unsigned numeric asset_id")
                else:
                    check(isinstance(raw_id, str), "Expected Wind string")
                check(not catalog or str(raw_id) in catalog, f"Unknown asset {raw_id}")
                item = catalog[str(raw_id)] if catalog else {}
                code = item.get("wind_code", str(raw_id))
                display_name = item.get("display_name") or item.get("name") or code
                check(
                    display_name.strip() and len(display_name.encode("utf-16-le")) <= 192,
                    "Invalid display name",
                )
                measure, unit = row["measure"], row.get("unit", item.get("unit"))
                if args.batch_dir:
                    check(unit == ("percent" if measure == "yield" else "index_points"), "Bad v1 batch unit")
                check(re.fullmatch("[A-Za-z0-9._-]{1,48}", code), f"Invalid asset {code}")
                check(
                    (measure == "yield" and unit == "percent")
                    or (
                        measure == "close"
                        and unit
                        and unit != "percent"
                        and re.fullmatch("[a-z][a-z0-9_]{0,47}", unit)
                    ),
                    f"{code} bad measure or unit",
                )
                check(
                    item.get("measure", measure) == measure and item.get("unit", unit) == unit,
                    "Unit mismatch",
                )
                check(identities.setdefault(code, (measure, unit)) == (measure, unit), "Inconsistent series")
                file_id = digest(row["source_file_id"])
                check(file_id == item.get("source_file_id", file_id), f"{code} source mismatch")
                batch_id = digest(row["batch_id"])
                if expected is None:
                    expected = batch_id
                check(batch_id == expected, "Use one resolved batch per replay")
                day, value = row["trade_date"], row["value"]
                check(
                    type(day) is date and 1900 <= day.year <= 2299 and day > last.get(code, date.min),
                    f"{code} duplicate or invalid date",
                )
                check(
                    isinstance(value, Decimal)
                    and value.is_finite()
                    and abs(value) < 10**12
                    and value == value.quantize(Decimal("1e-12")),
                    "Expected Decimal(24,12)",
                )
                check(type(row["source_line"]) is int and 2 <= row["source_line"] < 2**32, "Bad source line")
                timestamp = row.get(time_field)
                if timestamp is not None:
                    check(timestamp.utcoffset() is not None, "Timezone required")
                    timestamp = timestamp.astimezone(UTC).isoformat().replace("+00:00", "Z")
                if getattr(args, "content", None):
                    days.add(day)
                last[code] = day
                counts[code] = counts.get(code, 0) + 1
                if args.models and code not in versions:
                    check(code in models, f"{code} missing model")
                    versions[code] = export_model(models[code], code, measure, unit, target / "models")
                message = {
                    "kind": "asset",
                    "wind_code": code,
                    "display_name": display_name,
                    "measure": measure,
                    "unit": unit,
                    "value": format(value, ".12f"),
                    "trade_date": day.isoformat(),
                    "batch_id": batch_id,
                    "source_file_id": file_id,
                    "source_line": row["source_line"],
                    "available_at": timestamp,
                    "revision": 0,
                    "model_version": versions.get(code),
                }
                out.write(json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n")
    if args.batch_dir:
        check(
            all(counts.get(k, 0) == item["accepted_rows"] for k, item in catalog.items()),
            "Manifest row counts differ",
        )
    indicator_path = target / "indicators.ndjson"
    with indicator_path.open("w", encoding="utf8", newline="\n") as out:
        for day, (amount, source) in sorted(turnover.items()):
            timestamp = source.get("available_at")
            if timestamp is not None:
                check(timestamp.utcoffset() is not None, "Indicator available_at must include a time zone")
                timestamp = timestamp.astimezone(UTC).isoformat().replace("+00:00", "Z")
            message = {
                "kind": "market_indicator",
                "indicator_code": TURNOVER,
                "observation_date": day.isoformat(),
                "value": format(amount, "f"),
                "unit": "万亿元",
                "batch_id": warehouse.datasets["dwd_indicator_value"]["batch_id"] if warehouse else None,
                "source_file_id": digest(source["source_file_id"]),
                "source_row": int(source["source_row"]),
                "source_column": source["source_column"],
                "source_sheet": source["source_sheet"],
                "available_at": timestamp,
            }
            out.write(json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n")

    summary = {
        "batch_id": expected,
        "assets": len(counts),
        "rows": sum(counts.values()),
        "models": len(versions),
        "sha256": sha(target / "observations.ndjson"),
        "indicator_rows": len(turnover),
        "indicators_sha256": sha(indicator_path),
    }
    if warehouse is not None:
        summary["package_id"] = warehouse.package_id
        summary["turnover_rows"] = len(turnover)
    if getattr(args, "content", None):
        news_path = target / "news.ndjson"
        news_count, alert_count = export_news(args.content, news_path, days | set(turnover), catalog, counts,
                                             getattr(args, "content_ids", None))
        summary.update(news_sha256=sha(news_path), news_count=news_count, news_alert_count=alert_count)
    (target / "input.json").write_text(json.dumps(summary, indent=2), encoding="utf8")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--warehouse", type=Path, help="History package directory containing manifest.json")
    source.add_argument("--batch-dir", type=Path)
    source.add_argument("--daily-file", type=Path)
    source.add_argument("--dwd-file", type=Path)
    parser.add_argument("--dictionary", type=Path)
    parser.add_argument("--models", type=Path)
    parser.add_argument("--content", type=Path, help="Optional cleaned content JSONL for historical news")
    parser.add_argument("--content-ids", type=Path, help="Optional CSV of source_type, source_record_key, content_id")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if (args.dwd_file and not args.dictionary) or ((args.batch_dir or args.warehouse) and args.dictionary):
        parser.error("DWD requires --dictionary. A staged batch or warehouse has its own catalog.")
    args.output = artifact_path(args.output)
    check(not args.output.exists(), "Choose a new output directory")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    # Inherit the parent ACL so a read-only bind mount in Docker Desktop can access the result.
    target = args.output.with_name(".preparing-" + uuid.uuid4().hex)
    target.mkdir()
    try:
        summary = prepare(args, target)
        target.rename(args.output)
    except BaseException:
        shutil.rmtree(target, ignore_errors=True)
        raise
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
