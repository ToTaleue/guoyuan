"""Export a published feature batch or stage and publish its verified package."""

import argparse
import gzip
from hashlib import file_digest, sha256
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory

from feature_warehouse import PREPARED, init_stores, object_client, publish_batch, published_result, write_identity
from import_history import BUCKET, PACKAGE, clickhouse, clickhouse_request, digest, json_bytes, read_manifest

# FINAL leaves one row for each sorting key. Export in that order so the raw digest
# also verifies a restored table independently of part boundaries and compression.
KEYS = {
    "dws_asset_daily_feature": "asset_id, measure, trade_date",
    "ads_asset_daily_regime": "asset_id, measure, trade_date",
    "dws_market_daily_feature": "trade_date, group_version",
    "ads_asset_pattern_event": "asset_id, measure, trade_date, event_rule_id, assumeNotNull(event_id)",
    "ads_asset_pattern_evidence": "asset_id, measure, trade_date, event_rule_id, event_id",
    "audit_flink_late_observation": "kafka_partition, kafka_offset",
}
SNAPSHOT = Path("/feature-package")
ARTIFACTS = ("models.json", "rule/rule.json", "rule/rule.sha256", "rule/validation.json",
             "research/research.json", "research/research.sha256")


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{64}", value):
        raise ValueError(f"Invalid identifier: {value}")
    return value


def scope(result):
    return f"WHERE result_batch_id = '{identifier(result)}'"


def columns(table):
    rows = clickhouse(f"DESCRIBE TABLE {table} FORMAT JSONEachRow").splitlines()
    return [(row["name"], row["type"]) for row in map(json.loads, rows)]


def ordered_rows(table, result):
    return clickhouse_request(f"SELECT * FROM {table} FINAL {scope(result)} ORDER BY {KEYS[table]} FORMAT RowBinary")


def stats(table, result, batch):
    total, scoped = clickhouse(
        f"SELECT count(), countIf(batch_id = '{identifier(batch)}') FROM {table} FINAL {scope(result)}"
    ).split("\t")
    if total != scoped:
        raise ValueError(f"Unexpected history batch in {table}")
    return int(total)


def describe(path):
    return {"bytes": path.stat().st_size, "sha256": digest(path)}


def frozen_versions(root, identity):
    models = root / "models.json"
    rule = root / "rule/rule.json"
    research = root / "research/research.json"
    versions = sorted({identifier(model["model_version"]) for model in json.loads(models.read_bytes()).values()})
    if (digest(models) != identity["models_sha256"] or digest(rule) != identity["rule_version"] or
            rule.with_suffix(".sha256").read_text().strip() != identity["rule_version"] or
            research.with_suffix(".sha256").read_text().strip() != digest(research)):
        raise ValueError("Frozen artifacts differ from their published versions")
    report = json.loads(research.read_bytes())
    if report["batch_id"] != identity["asset_batch_id"] or report["alerts"]["rule_sha256"] != identity["rule_version"]:
        raise ValueError("Research report uses a different batch or rule")
    return versions


def verify_model_rows(result, versions):
    stored = clickhouse(f"SELECT DISTINCT model_version FROM ads_asset_daily_regime FINAL {scope(result)}")
    if not stored or not set(stored.splitlines()) <= set(versions):
        raise ValueError("State rows reference an unknown model version")


def export_package(destination, result, identity):
    batch = identifier(identity["asset_batch_id"])
    key = clickhouse("SELECT manifest_key FROM feature_result_publication "
                     f"{scope(result)} AND batch_id = '{batch}' LIMIT 1")
    if key != f"features/{result}/manifest.json":
        raise ValueError("Feature batch must be published before export")
    with object_client().get_object(Bucket=BUCKET, Key=key)["Body"] as archived:
        publication = json.load(archived)
    expected_counts = publication.pop("tables")
    if publication != {**identity, "result_batch_id": result} or set(expected_counts) != set(KEYS):
        raise ValueError("Publication differs from the result identity")

    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temp:
        root = Path(temp) / "package"
        inputs = [PREPARED / "daily/models.json", *(PREPARED / name for name in ARTIFACTS[1:4]),
                  *(PREPARED / "research/summary" / Path(name).name for name in ARTIFACTS[4:])]
        for name, source in zip(ARTIFACTS, inputs, strict=True):
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        versions = frozen_versions(root, identity)
        verify_model_rows(result, versions)
        (root / "models").mkdir()
        paths = list(ARTIFACTS)
        for version in versions:
            name = f"models/{version}.json"
            shutil.copyfile(PREPARED / "replay" / name, root / name)
            if digest(root / name) != version:
                raise ValueError(f"Model checksum mismatch: {name}")
            paths.append(name)
        tables = {}
        for table, expected in expected_counts.items():
            count = stats(table, result, batch)
            if count != expected:
                raise ValueError(f"{table}: expected {expected} rows, found {count}")
            name = f"{table}.rowbinary.gz"
            with ordered_rows(table, result) as source, gzip.open(root / name, "wb") as output:
                shutil.copyfileobj(source, output)
            with gzip.open(root / name, "rb") as stream:
                row_digest = file_digest(stream, "sha256").hexdigest()
            tables[table] = {"rows": count, "columns": columns(table), "rows_sha256": row_digest}
            paths.append(name)
        metadata = {"format_version": 1, "result_batch_id": result, "identity": identity,
                    "model_versions": versions, "tables": tables,
                    "files": {name: describe(root / name) for name in paths}}
        (root / "manifest.json").write_bytes(json_bytes(metadata) + b"\n")
        if destination.exists():
            raise FileExistsError(destination)
        root.rename(destination)
    print(f"Exported {result} to {destination}: {expected_counts}")


def read_package(root):
    metadata = json.loads((root / "manifest.json").read_bytes())
    result = identifier(metadata["result_batch_id"])
    identity = metadata["identity"]
    if (metadata["format_version"] != 1 or identity["schema_version"] != 1 or
            sha256(json_bytes(identity)).hexdigest() != result or set(metadata["tables"]) != set(KEYS)):
        raise ValueError("Invalid feature package identity or table list")
    versions = metadata["model_versions"]
    names = {*ARTIFACTS, *(f"models/{identifier(version)}.json" for version in versions),
             *(f"{table}.rowbinary.gz" for table in KEYS)}
    if set(metadata["files"]) != names:
        raise ValueError("Invalid feature package file list")
    for name in names:
        path = root / name
        if not path.resolve().is_relative_to(root.resolve()) or describe(path) != metadata["files"][name]:
            raise ValueError(f"Feature package checksum or path mismatch: {name}")
    if versions != frozen_versions(root, identity) or any(
            metadata["files"][f"models/{version}.json"]["sha256"] != version for version in versions):
        raise ValueError("Feature package model version mismatch")
    return result, identity, metadata["tables"]


def restore_package(root):
    result, identity, tables = read_package(root)
    history = read_manifest(PACKAGE)
    batches = {item["dataset"]: item for item in history["datasets"]}
    asset = batches["dwd_asset_daily"]
    batch = identifier(identity["asset_batch_id"])
    if (history["package_id"] != identity["package_id"] or batch != asset["batch_id"] or
            batches["dwd_indicator_value"]["batch_id"] != identity["indicator_batch_id"] or
            asset["facts"]["rows"] != identity["expected_feature_rows"] or
            asset["dictionary"]["rows"] != identity["expected_assets"] or
            tables["dws_asset_daily_feature"]["rows"] != identity["expected_feature_rows"] or
            tables["ads_asset_daily_regime"]["rows"] != identity["expected_regime_rows"]):
        raise ValueError("Feature package does not cover the imported history")

    init_stores(identity)
    already_published = clickhouse(f"SELECT count() > 0 FROM feature_result_publication {scope(result)}") == "1"
    counts = {}
    for table, item in tables.items():
        actual_columns = columns(table)
        if item["columns"] != [list(column) for column in actual_columns]:
            raise ValueError(f"Column schema mismatch: {table}")
        expected = item["rows"]
        actual = stats(table, result, batch)
        if actual != expected and not already_published and 0 <= actual < expected:
            schema = ", ".join(f"{name} {kind}" for name, kind in actual_columns)
            schema = schema.replace("'", "\\'")
            query = (f"INSERT INTO {table} SELECT * FROM input('{schema}') "
                     f"WHERE throwIf(result_batch_id != '{result}' OR batch_id != '{batch}', "
                     "'Unexpected batch in feature package') = 0 FORMAT RowBinary")
            with clickhouse_request(query, (root / f"{table}.rowbinary.gz").read_bytes(), gzip=True) as response:
                response.read()
        counts[table] = stats(table, result, batch)
        if counts[table] != expected:
            raise ValueError(f"Verification failed for {table}: {counts[table]}/{expected} rows")
        # The publication row is only written after full readback. On restart,
        # recheck the package and persisted counts without streaming the tables again.
        if not already_published:
            with ordered_rows(table, result) as stream:
                restored = file_digest(stream, "sha256").hexdigest()
            if restored != item["rows_sha256"]:
                raise ValueError(f"Content digest mismatch for {table}")
    verify_model_rows(result, [path.stem for path in (root / "models").glob("*.json")])
    publish_batch(result, identity, counts, root / "models", root / "rule/rule.json")
    write_identity(result, identity)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("export", "restore"))
    parser.add_argument("directory", nargs="?", type=Path, default=SNAPSHOT)
    args = parser.parse_args()
    if args.action == "export":
        export_package(args.directory, *published_result())
    else:
        restore_package(args.directory)
