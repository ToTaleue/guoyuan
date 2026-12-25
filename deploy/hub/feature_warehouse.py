"""Initialize the shared stores and publish a verified Flink result batch."""

import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.request import urlopen

import boto3
from botocore.config import Config
import pymysql

from import_history import archive_object, BUCKET, clickhouse, DATABASE, json_bytes, read_manifest, PACKAGE

PREPARED = Path("/prepared")
POLICY = {"EVENT_Z": "3", "EVENT_CONFIRM": "2", "EVENT_HORIZON": "5"}
TABLES = ("dws_asset_daily_feature", "ads_asset_daily_regime", "dws_market_daily_feature",
          "ads_asset_pattern_event", "ads_asset_pattern_evidence", "audit_flink_late_observation")


def load(path):
    return json.loads(path.read_bytes())


def result_manifest():
    replay = load(PREPARED / "replay/input.json")
    daily = load(PREPARED / "daily/manifest.json")
    package = read_manifest(PACKAGE)
    sources = {source["dataset"]: source["batch_id"] for source in package["datasets"]}
    if package["package_id"] != replay["package_id"] or sources["dwd_asset_daily"] != replay["batch_id"]:
        raise ValueError("Prepared replay differs from the history package")
    return {
        "schema_version": 1,
        "package_id": package["package_id"],
        "asset_batch_id": replay["batch_id"],
        "indicator_batch_id": sources["dwd_indicator_value"],
        "observations_sha256": replay["sha256"],
        "indicators_sha256": replay["indicators_sha256"],
        "models_sha256": daily["files"]["models.json"]["sha256"],
        "rule_version": (PREPARED / "rule/rule.sha256").read_text().strip(),
        "event_policy": {name: os.environ.get(name, value) for name, value in POLICY.items()},
        "expected_assets": replay["assets"],
        "expected_feature_rows": replay["rows"],
        "expected_regime_rows": daily["files"]["ads_market_regime.parquet"]["rows"],
    }


def json_rows(table, rows):
    clickhouse(f"INSERT INTO {table} FORMAT JSONEachRow", b"\n".join(json_bytes(row).strip() for row in rows))


def init_stores(manifest):
    for statement in Path("/app/hub/features.sql").read_text().split(";"):
        if statement.strip():
            clickhouse(statement)
    for role, path in [("stream_writer", "/write/ch_writer"), ("stream_reader", "/read/ch_reader")]:
        digest = hashlib.sha256(Path(path).read_bytes().strip()).hexdigest()
        clickhouse(f"CREATE USER IF NOT EXISTS {role} IDENTIFIED WITH sha256_hash BY '{digest}'")
        clickhouse(f"ALTER USER {role} IDENTIFIED WITH sha256_hash BY '{digest}'")
    for table in ("daily", "market_group", "cep_match", "late"):
        clickhouse(f"GRANT INSERT ON {DATABASE}.flink_input_{table} TO stream_writer")
        clickhouse(f"GRANT SELECT ON {DATABASE}.feature_{table} TO stream_reader")
    for table in (*TABLES, "current_feature_result", "feature_result_publication", "feature_latest", "feature_latest_index"):
        clickhouse(f"GRANT SELECT ON {DATABASE}.{table} TO stream_reader")

    batch = manifest["asset_batch_id"]
    with pymysql.connect(host="mysql", user="guoyuan", password=os.environ["MYSQL_PASSWORD"],
                         database=DATABASE) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT asset_id, wind_code, measure FROM dim_asset")
            rows = cursor.fetchall()
    if len(rows) != manifest["expected_assets"]:
        raise ValueError("History asset directory differs from the replay")
    json_rows("feature_asset_lookup", ({"batch_id": batch, "asset_id": asset, "wind_code": code, "measure": measure}
                                      for asset, code, measure in rows))

    with pymysql.connect(host="mysql", user="root", password=os.environ["MYSQL_ROOT_PASSWORD"],
                         autocommit=True) as connection:
        with connection.cursor() as cursor:
            password = Path("/alerts/alerts_mysql").read_text().strip()
            cursor.execute("CREATE DATABASE IF NOT EXISTS guoyuan_alerts CHARACTER SET utf8mb4 COLLATE utf8mb4_bin")
            cursor.execute("CREATE USER IF NOT EXISTS 'alert_service'@'%%' IDENTIFIED BY %s", (password,))
            cursor.execute("ALTER USER 'alert_service'@'%%' IDENTIFIED BY %s", (password,))
            cursor.execute("GRANT ALL PRIVILEGES ON guoyuan_alerts.* TO 'alert_service'@'%'")


def write_identity(result, manifest):
    output = Path("/result")
    payload = json_bytes(manifest)
    for name, data in [("manifest.json", payload), ("id", result.encode())]:
        scratch = output / (name + ".tmp")
        scratch.write_bytes(data)
        scratch.replace(output / name)
    print(f"Warehouse ready for result {result}")


def init():
    manifest = result_manifest()
    init_stores(manifest)
    write_identity(hashlib.sha256(json_bytes(manifest)).hexdigest(), manifest)


def object_store():
    identities = [{
        "name": "warehouse", "credentials": [{"accessKey": os.environ["AWS_ACCESS_KEY_ID"],
                                                 "secretKey": os.environ["AWS_SECRET_ACCESS_KEY"]}],
        "actions": ["Read:guoyuan-ods", "List:guoyuan-ods", "Write:guoyuan-ods", "Tagging:guoyuan-ods"],
    }]
    for name, bucket, secret in [("flink", "guoyuan-state", "/write/s3"),
                                 ("archive", "guoyuan-archive", "/archive/s3")]:
        identities.append({"name": name, "credentials": [{"accessKey": bucket,
                           "secretKey": Path(secret).read_text().strip()}],
                           "actions": [f"{action}:{bucket}" for action in ("Read", "List", "Write", "Tagging")]})
    target = Path("/iam/identities.json")
    target.write_bytes(json_bytes({"identities": identities}))
    target.chmod(0o600)


def published_result():
    payload = Path("/result/manifest.json").read_bytes()
    result = Path("/result/id").read_text().strip()
    if hashlib.sha256(payload).hexdigest() != result:
        raise ValueError("Invalid result manifest")
    return result, json.loads(payload)


def publish():
    result, manifest = published_result()
    batch = manifest["asset_batch_id"]
    for identifier in (result, batch):
        if not re.fullmatch("[0-9a-f]{64}", identifier):
            raise ValueError("Invalid batch ID")
    scope = f"WHERE result_batch_id = '{result}'"
    base = "http://task2-features:8080/api/stream"
    expected = (manifest["expected_feature_rows"], manifest["expected_regime_rows"])
    deadline = time.monotonic() + 420
    status = "waiting for Flink and alert service"
    while time.monotonic() < deadline:
        try:
            with urlopen(f"{base}/health", timeout=5) as response:
                health = json.load(response)
            kafka, flink = health["kafka"], health["flink"]
            if kafka["end"] and kafka["end"] == kafka["committed"] and flink["state"] == "RUNNING" and flink["checkpoints"]:
                counts = {table: int(clickhouse(f"SELECT count() FROM {table} FINAL {scope}")) for table in TABLES}
                daily, regime = (counts[table] for table in TABLES[:2])
                with urlopen(f"{base}/alerts?batch={batch}&asset=000300.SH&measure=close", timeout=5) as response:
                    ledger = json.load(response)["status"]["totals"]
                status = f"features {daily}/{expected[0]}, regimes {regime}/{expected[1]}, alerts {ledger}"
                if (daily, regime) == expected and counts[TABLES[2]] > 0 and ledger["decisions"] == regime and not ledger["pending"]:
                    break
            else:
                status = f"Kafka {kafka['committed']}/{kafka['end']}, Flink {flink['state']}"
        except (OSError, ValueError, RuntimeError) as error:
            status = str(error)
        time.sleep(2)
    else:
        raise RuntimeError(f"Result batch did not become ready: {status}")

    publish_batch(result, manifest, counts, PREPARED / "replay/models", PREPARED / "rule/rule.json")


def object_client():
    return boto3.client("s3", endpoint_url="http://seaweedfs:8333", config=Config(s3={"addressing_style": "path"}))


def publish_batch(result, manifest, counts, models, rule_path):
    batch = manifest["asset_batch_id"]
    scope = f"WHERE result_batch_id = '{result}'"
    s3 = object_client()
    prefix = f"features/{result}"
    for path in sorted(models.glob("*.json")):
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if path.stem != digest:
            raise ValueError(f"Frozen model differs: {path.name}")
        archive_object(s3, f"{prefix}/models/{path.name}", data, digest, len(data))
    rule = rule_path.read_bytes()
    if hashlib.sha256(rule).hexdigest() != manifest["rule_version"]:
        raise ValueError("Frozen rule differs from the result")
    archive_object(s3, f"{prefix}/rule.json", rule, manifest["rule_version"], len(rule))
    payload = json_bytes({**manifest, "result_batch_id": result, "tables": counts})
    key = f"{prefix}/manifest.json"
    archive_object(s3, key, payload, hashlib.sha256(payload).hexdigest(), len(payload))
    indexed = int(clickhouse(f"SELECT count() FROM feature_latest_index FINAL {scope}"))
    if indexed != manifest["expected_assets"]:
        clickhouse(f"""
        INSERT INTO feature_latest_index
        SELECT result_batch_id, batch_id, asset_id, measure, max(trade_date), count()
        FROM dws_asset_daily_feature FINAL {scope}
        GROUP BY result_batch_id, batch_id, asset_id, measure
        """)
    current = clickhouse(f"SELECT result_batch_id FROM current_feature_result WHERE batch_id = '{batch}'")
    if current != result:
        json_rows("feature_result_publication", [{"batch_id": batch, "result_batch_id": result, "manifest_key": key}])
    print(f"Published {result}: {counts}")


if __name__ == "__main__":
    {"init": init, "object-store": object_store, "publish": publish}[sys.argv[1]]()
