"""Read task one's staged market_daily, audited CSVs or a resolved DWD export."""

import csv
import hashlib
import json
import os
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import pyarrow.parquet as pq


def artifact_path(path):
    """Normalize Windows I/O paths before appending staging names and 64-digit model IDs."""
    if os.name != "nt":
        return path
    absolute = os.path.abspath(path)
    if absolute.startswith(("\\\\?\\", "\\\\.\\")):
        return Path(absolute)
    if absolute.startswith("\\\\"):
        return Path("\\\\?\\UNC\\" + absolute[2:])
    return Path("\\\\?\\" + absolute)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def csv_rows(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream, strict=True)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def is_digest(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def validate_observation(row, previous):
    day, value = row["trade_date"], row["value"]
    check(type(day) is date and (previous is None or day > previous), f"Unsorted or duplicate date {day}")
    check(
        isinstance(value, Decimal)
        and value.is_finite()
        and abs(value) < 10**12
        and value == value.quantize(Decimal("1e-12")),
        f"{day}: expected Decimal(24,12)",
    )
    check(
        is_digest(row["batch_id"])
        and is_digest(row["source_file_id"])
        and type(row["source_line"]) is int
        and 2 <= row["source_line"] < 2**32,
        f"{day}: invalid lineage",
    )
    available = row.get("available_at")
    check(
        available is None or (isinstance(available, datetime) and available.utcoffset() is not None),
        f"{day}: available_at must include a time zone",
    )


@dataclass
class Series:
    wind_code: str
    asset_id: int | None
    measure: str
    unit: str
    rows: list[dict]

    def __post_init__(self):
        check(
            isinstance(self.wind_code, str)
            and self.wind_code.strip()
            and self.unit
            and self.measure in {"close", "yield"},
            "Invalid asset or unit",
        )
        check(self.measure != "yield" or self.unit == "percent", f"{self.wind_code}: yield must be percent")
        check(self.rows, f"{self.wind_code}: no accepted observations")
        self.rows.sort(key=lambda r: r["trade_date"])
        previous = None
        for row in self.rows:
            validate_observation(row, previous)
            previous = row["trade_date"]


def staged_batch(directory):
    """main v1 uses a Wind string in asset_id. Do not invent database IDs."""
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    check(
        (manifest["dataset"], manifest["schema_version"], manifest["adapter_version"])
        == ("market_daily", 1, 1),
        "Unsupported market_daily contract",
    )
    for filename in ("market_daily.parquet", "rejects.jsonl"):
        check(sha256(directory / filename) == manifest["files"][filename], f"{filename}: checksum mismatch")
    with (directory / "rejects.jsonl").open(encoding="utf-8") as rejects:
        check(
            sum(1 for _ in rejects) == sum(s["rejected_rows"] for s in manifest["sources"]),
            "Rejected row count mismatch",
        )
    identity = {k: manifest[k] for k in ("dataset", "schema_version", "adapter_version", "catalog_sha256")}
    fields = ("asset_id", "name", "display_name", "calendar", "measure", "source_file_id")
    identity["sources"] = [{k: s[k] for k in fields} for s in manifest["sources"]]
    expected = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    check(expected == manifest["batch_id"], "Manifest batch ID mismatch")
    grouped = defaultdict(list)
    for row in pq.read_table(directory / "market_daily.parquet").to_pylist():
        grouped[row.pop("asset_id")].append(row)
    for source in manifest["sources"]:
        code, measure = source["asset_id"], source["measure"]
        unit = "percent" if measure == "yield" else "index_points"
        rows = grouped.pop(code, [])
        check(
            len(rows) == source["accepted_rows"]
            and source["input_rows"] == len(rows) + source["duplicate_rows"] + source["rejected_rows"],
            f"{code}: manifest count mismatch",
        )
        for row in rows:
            check(
                (row["batch_id"], row["source_file_id"], row["measure"], row["unit"])
                == (expected, source["source_file_id"], measure, unit),
                f"{code}: inconsistent source or unit",
            )
        yield Series(code, None, measure, unit, rows)
    check(not grouped, "Unlisted asset in batch")


def packaged_market(warehouse):
    """Preserve the package batch and audit notes without re-cleaning the ODS."""
    table, catalog = warehouse.market()
    marks = defaultdict(list)
    for flag in csv_rows(warehouse.audit("dwd_asset_daily", "market_quality.csv")):
        if flag["action"] != "exclude":
            marks[flag["wind_code"], int(flag["source_line"])].append(flag)
    grouped = defaultdict(list)
    for batch in table.to_batches(max_chunksize=8192):
        for row in batch.to_pylist():
            code = row["wind_code"]
            flags = marks.pop((code, row["source_line"]), [])
            for flag in flags:
                check(
                    flag["action"] in {"keep", "review"}
                    and flag["date"] == row["trade_date"].isoformat()
                    and Decimal(flag["value"]) == row["value"],
                    f"{code}: inconsistent market audit",
                )
            row["audit"] = "|".join(f"{f['action']}:{f['reason']}" for f in flags)
            grouped[code].append(row)
    check(not marks, "Unmatched market audit entries")
    for code, item in catalog.items():
        yield Series(code, None, item["measure"], item["unit"], grouped.pop(code))


def dwd_export(parquet, dictionary):
    """Resolved dwd_asset_daily snapshot, joined by dim_asset.asset_id."""
    catalog, codes = {}, set()
    for item in csv_rows(dictionary):
        key, code = int(item["asset_id"]), item["wind_code"]
        check(0 < key < 2**64 and key not in catalog and code not in codes, "Invalid/duplicate dim_asset key")
        catalog[key] = item
        codes.add(code)
    grouped = defaultdict(list)
    source = pq.ParquetFile(parquet)
    columns = ["asset_id", "trade_date", "measure", "value", "source_file_id", "source_line", "batch_id"]
    columns.extend(k for k in ("unit", "available_at") if k in source.schema_arrow.names)
    for row in (r for batch in source.iter_batches(columns=columns) for r in batch.to_pylist()):
        key = row["asset_id"]
        check(type(key) is int and key in catalog, f"Unmapped internal asset_id {key}")
        item = catalog[key]
        check(
            row["measure"] == item["measure"] and row.get("unit", item["unit"]) == item["unit"],
            f"{key}: dictionary mismatch",
        )
        # ClickHouse FixedString(64) can be exported as Arrow fixed-width binary.
        for field in ("source_file_id", "batch_id"):
            if isinstance(row[field], bytes):
                row[field] = row[field].decode("ascii")
        grouped[key].append(row)
    for key, rows in sorted(grouped.items()):
        item = catalog[key]
        yield Series(item["wind_code"], key, item["measure"], item["unit"], rows)


def audited_csv(cleaned, market):
    """Use dev-branch audit decisions on original physical lines, preserving source hashes."""
    flags = defaultdict(lambda: defaultdict(list))
    quality = cleaned / "market" / "market_quality.csv"
    dictionary = cleaned / "dim_asset.csv"
    for flag in csv_rows(quality):
        check(flag["source_line"], f"{flag['wind_code']} {flag['date']}: resolve missing calendar day first")
        check(flag["action"] in {"exclude", "keep", "review"}, "Unknown audit decision")
        flags[flag["wind_code"]][int(flag["source_line"])].append(flag)

    # Until task one publishes ingest_batch, identify this local snapshot by its inputs.
    catalog = list(csv_rows(dictionary))
    files = {}
    for item in catalog:
        code, name = item["wind_code"], item["name"] + ".csv"
        check(
            code not in files
            and Path(name).name == name
            and "\\" not in name
            and ":" not in name
            and (market / name).resolve().parent == market.resolve(),
            "Invalid asset dictionary",
        )
        files[code] = (market / name, sha256(market / name))
    digests = [sha256(dictionary), sha256(quality), *(digest for _, digest in files.values())]
    batch = hashlib.sha256(("audited-csv-v1:" + "".join(digests)).encode()).hexdigest()
    for item in catalog:
        code, measure = item["wind_code"], item["measure"]
        path, digest = files[code]
        decisions = flags.pop(code, {})
        rows, dates = [], set()
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream, strict=True)
            check(reader.fieldnames == ["date", measure], f"{code}: header mismatch")
            for raw in reader:
                line, day, value = reader.line_num, date.fromisoformat(raw["date"]), Decimal(raw[measure])
                check(
                    None not in raw
                    and day not in dates
                    and day.isoformat() == raw["date"]
                    and value.is_finite(),
                    f"{code}:{line}: invalid or duplicate observation",
                )
                dates.add(day)
                marks = decisions.pop(line, [])
                for flag in marks:
                    check(
                        (flag["source_file"], flag["date"], Decimal(flag["value"]))
                        == (path.name, raw["date"], value),
                        f"{code}:{line}: stale audit, rerun cleaning",
                    )
                if any(mark["action"] == "exclude" for mark in marks):
                    continue
                rows.append(
                    {
                        "trade_date": day,
                        "value": value,
                        "source_file_id": digest,
                        "source_line": line,
                        "batch_id": batch,
                        "audit": "|".join(f"{m['action']}:{m['reason']}" for m in marks),
                    }
                )
        check(
            not decisions
            and len(dates) == int(item["row_count"])
            and min(dates).isoformat() == item["start_date"]
            and max(dates).isoformat() == item["end_date"],
            f"{code}: source does not match audit",
        )
        yield Series(code, None, measure, item["unit"], rows)
    check(not flags, "Audit contains an unknown asset")


TURNOVER = "commodity_futures_turnover"


def turnover_observations(indicators, *, warehouse=None):
    """The one identified turnover series is descriptive only, never a predictor."""
    if warehouse is None:
        dictionary = indicators / "indicator_catalog.csv"
        quality = indicators / "indicator_quality.csv"
        rows = csv_rows(indicators / "indicator_observations.csv")
    else:
        dataset = "dwd_indicator_value"
        dictionary = warehouse.path(dataset, "dictionary")
        quality = warehouse.audit(dataset, "indicator_quality.csv")
        rows = pq.read_table(
            warehouse.path(dataset, "facts"), filters=[("indicator_code", "=", TURNOVER)]
        ).to_pylist()
    catalog = [r for r in csv_rows(dictionary) if r["indicator_code"] == TURNOVER]
    check(
        len(catalog) == 1 and catalog[0]["unit"] == "万亿元" and catalog[0]["frequency"] == "daily",
        "Expected daily commodity turnover in trillions of yuan",
    )
    observations = {}
    for row in rows:
        if row["indicator_code"] != TURNOVER:
            continue
        day, amount = row["observation_date"], Decimal(row["value"])
        if isinstance(day, str):
            day = date.fromisoformat(day)
        check(
            day not in observations
            and amount.is_finite()
            and amount >= 0
            and amount < 10**18
            and amount.as_tuple().exponent >= -20
            and is_digest(row["source_file_id"]),
            f"Invalid or duplicate turnover {day}",
        )
        observations[day] = (amount, row)
    audit = [r for r in csv_rows(quality) if r["indicator_code"] == TURNOVER]
    check(
        len(audit) == 1
        and observations
        and len(observations) == int(audit[0]["accepted"])
        and not int(audit[0]["conflict"])
        and not int(audit[0]["rejected"])
        and all(r["source_file_id"] == audit[0]["source_file_id"] for _, r in observations.values()),
        "Missing or inconsistent commodity turnover series",
    )
    return observations
