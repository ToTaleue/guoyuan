# /// script
# requires-python = ">=3.11"
# dependencies = ["pyarrow==26.0.1"]
# ///

import argparse
import csv
import hashlib
import io
import json
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.parquet as pq

DATASET = "market_daily"
SCHEMA_VERSION = 1
ADAPTER_VERSION = 1
SEED_ASSETS = ("000300.SH", "000905.SH", "S0059744", "S0059747", "S0059749", "S0059752")
VALUE_SCALE = Decimal("0.000000000001")
SCHEMA = pa.schema([
    pa.field("asset_id", pa.string(), nullable=False),
    pa.field("trade_date", pa.date32(), nullable=False),
    pa.field("measure", pa.string(), nullable=False),
    pa.field("value", pa.decimal128(24, 12), nullable=False),
    pa.field("unit", pa.string(), nullable=False),
    pa.field("available_at", pa.timestamp("ms", tz="UTC")),
    pa.field("source_file_id", pa.string(), nullable=False),
    pa.field("source_line", pa.uint32(), nullable=False),
    pa.field("batch_id", pa.string(), nullable=False),
])


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def csv_reader(raw):
    return csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline=""), strict=True)


def normalize(raw, source, batch_id):
    measure = source["measure"]
    reader = csv_reader(raw)
    if reader.fieldnames != ["date", measure]:
        raise ValueError(f"{source['name']}: unexpected header {reader.fieldnames}")
    rows = {}
    rejects = []
    duplicates = 0
    for record in reader:
        line = reader.line_num
        try:
            if None in record or any(value is None for value in record.values()):
                raise ValueError("wrong_column_count")
            try:
                day = date.fromisoformat(record["date"])
                if day.isoformat() != record["date"]:
                    raise ValueError()
            except ValueError:
                raise ValueError("invalid_trade_date") from None
            try:
                value = Decimal(record[measure])
                if not value.is_finite() or abs(value) >= 10**12 or value != value.quantize(VALUE_SCALE):
                    raise InvalidOperation()
            except InvalidOperation:
                raise ValueError("invalid_decimal_24_12") from None
        except ValueError as error:
            rejects.append(dict(source_file_id=source["source_file_id"], source_line=line,
                                reason=str(error), fields=record))
            continue
        if day in rows:
            if rows[day]["value"] != value:
                raise ValueError(f"{source['name']}:{line}: conflicting value for {day}")
            duplicates += 1
            continue
        rows[day] = dict(asset_id=source["asset_id"], trade_date=day, measure=measure, value=value,
                         unit="index_points" if measure == "close" else "percent", available_at=None,
                         source_file_id=source["source_file_id"], source_line=line, batch_id=batch_id)
    counts = dict(input_rows=len(rows) + duplicates + len(rejects), accepted_rows=len(rows),
                  duplicate_rows=duplicates, rejected_rows=len(rejects))
    return [rows[day] for day in sorted(rows)], rejects, counts


def stage(source_dir, output_dir):
    catalog = (source_dir / "代码对照.csv").read_bytes()
    entries = {row["Wind代码"]: row for row in csv_reader(catalog) if row["Wind代码"] in SEED_ASSETS}
    inputs = []
    for asset_id in SEED_ASSETS:
        row = entries[asset_id]
        filename = row["名称"] + ".csv"
        raw = (source_dir / filename).read_bytes()
        inputs.append((raw, dict(asset_id=asset_id, name=filename, display_name=row["名称"],
                                 calendar=row["交易日历"], measure=row["字段"], source_file_id=sha256(raw))))
    identity = dict(dataset=DATASET, schema_version=SCHEMA_VERSION, adapter_version=ADAPTER_VERSION,
                    catalog_sha256=sha256(catalog), sources=[source for _, source in inputs])
    batch_id = sha256(json.dumps(identity, sort_keys=True).encode())
    location = output_dir / batch_id
    output_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output_dir) as scratch:
        staging = Path(scratch) / batch_id
        staging.mkdir()
        rows, rejects, sources = [], [], []
        for raw, source in inputs:
            accepted, rejected, counts = normalize(raw, source, batch_id)
            rows.extend(accepted)
            rejects.extend(rejected)
            sources.append(dict(source, **counts))
        pq.write_table(pa.Table.from_pylist(rows, schema=SCHEMA), staging / "market_daily.parquet", compression="zstd")
        with (staging / "rejects.jsonl").open("w", encoding="utf-8") as output:
            for rejected in rejects:
                output.write(json.dumps(rejected, ensure_ascii=False) + "\n")
        files = {file.name: sha256(file.read_bytes()) for file in staging.iterdir()}
        manifest = dict(identity, batch_id=batch_id, sources=sources, files=files)
        payload = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        (staging / "manifest.json").write_text(payload, encoding="utf-8")
        try:
            staging.rename(location)
        except OSError:
            if not location.is_dir():
                raise
            if (location / "manifest.json").read_text(encoding="utf-8") != payload or any(
                sha256((location / name).read_bytes()) != digest for name, digest in files.items()
            ):
                raise ValueError(f"Existing staged batch failed verification: {location}") from None
    return location, manifest


def main():
    parser = argparse.ArgumentParser(description="Stage the first market_daily batch locally")
    parser.add_argument("--source-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    location, manifest = stage(args.source_dir, args.output_dir)
    for source in manifest["sources"]:
        print(f"{source['asset_id']} {source['name']}: {source['accepted_rows']} accepted, "
              f"{source['rejected_rows']} rejected, {source['duplicate_rows']} duplicates")
    print(location)


if __name__ == "__main__":
    main()
