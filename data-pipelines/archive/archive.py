"""Archive a single local replay, then verify or restore from an immutable manifest in SeaweedFS."""

import argparse
import hashlib
import json
import re
import shutil
import tempfile
import uuid
from datetime import UTC
from itertools import groupby
from pathlib import Path

import boto3
import pyarrow.parquet as pq
from boto3.s3.transfer import TransferConfig
from botocore.config import Config
from botocore.exceptions import ClientError

BUCKET = "guoyuan-archive"
SHA = r"[a-f0-9]{64}"
CHUNK = 8 * 1024 * 1024
FEED = Path("/feed")
RULES = Path("/rules")
DAILY = Path("/daily")
MARKET = Path("/market")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def file_hash(path):
    require(path.is_file() and not path.is_symlink(), f"Missing or linked file: {path.name}")
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def client():
    return boto3.client(
        "s3",
        endpoint_url="http://seaweedfs:8333",
        region_name="us-east-1",
        aws_access_key_id="guoyuan-archive",
        aws_secret_access_key=Path("/run/archive/s3").read_text().strip(),
        config=Config(
            s3={"addressing_style": "path"},
            signature_version="s3v4",
            proxies={},
            request_checksum_calculation="when_required",
            retries={"max_attempts": 4},
        ),
    )


def read_object(s3, key):
    with s3.get_object(Bucket=BUCKET, Key=key)["Body"] as stream:
        return stream.read()


def objects(s3):
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET):
        for item in page.get("Contents", []):
            yield item["Key"]


def check_access(s3):
    try:
        s3.list_objects_v2(Bucket="guoyuan-state", MaxKeys=1)
    except ClientError as exc:
        require(exc.response["ResponseMetadata"]["HTTPStatusCode"] == 403, "State bucket should be private")
    else:
        raise RuntimeError("Archive identity can read the state bucket")
    # Only this newly generated, disposable probe may be deleted. Archived objects are immutable.
    probe = "probes/" + uuid.uuid4().hex
    s3.put_object(Bucket=BUCKET, Key=probe, Body=b"archive-scope")
    require(read_object(s3, probe) == b"archive-scope", "Probe read failed")
    s3.delete_object(Bucket=BUCKET, Key=probe)
    require(probe not in set(objects(s3)), "Probe remained visible")
    print("Bucket isolation, write, list, read and probe removal OK")


def aligned(stream, table):
    # Numeric DWD IDs and Wind codes can order assets differently within the same trading day.
    ordered = table.sort_by([("trade_date", "ascending"), ("wind_code", "ascending")])
    reference = (r for batch in ordered.to_batches(max_chunksize=4096) for r in batch.to_pylist())
    rows = (json.loads(line) for line in stream)
    fields = ("wind_code", "measure", "unit", "source_file_id", "source_line", "batch_id")
    for day, group in groupby(rows, key=lambda r: r["trade_date"]):
        seen = set()
        for row in sorted(group, key=lambda r: r["wind_code"]):
            expected = next(reference, None)
            require(expected is not None and row["wind_code"] not in seen, "Extra or duplicate observation")
            seen.add(row["wind_code"])
            at = expected["source_available_at"]
            if at is not None:
                require(at.utcoffset() is not None, "Missing timezone")
                at = at.astimezone(UTC).isoformat().replace("+00:00", "Z")
            require(
                all(row[k] == expected[k] for k in fields)
                and day == expected["trade_date"].isoformat()
                and row["value"] == format(expected["value"], ".12f")
                and row["available_at"] == at
                and row["revision"] == 0,
                "Snapshot disagrees with DWS observation or lineage",
            )
            yield row
    require(next(reference, None) is None, "Missing observations")


def inputs(temp):
    info = json.loads((FEED / "input.json").read_text())
    obs = FEED / "observations.ndjson"
    indicators = FEED / "indicators.ndjson"
    require(info["sha256"] == file_hash(obs), "Snapshot corrupted")
    require(re.fullmatch(SHA, info["batch_id"]), "Invalid batch")
    indicator_rows = int(info.get("indicator_rows", 0))
    if indicator_rows:
        require(indicators.is_file(), "Missing market indicator feed")
        require(info["indicators_sha256"] == file_hash(indicators), "Market indicator snapshot corrupted")
    dws = DAILY / "dws_asset_daily.parquet"
    manifest = json.loads((DAILY / "manifest.json").read_text())
    require(file_hash(dws) == manifest["files"][dws.name]["sha256"], "DWS checksum mismatch")
    fields = [
        "wind_code",
        "trade_date",
        "measure",
        "unit",
        "value",
        "batch_id",
        "source_file_id",
        "source_line",
        "source_available_at",
        "audit",
    ]
    original = pq.read_table(dws, columns=fields, use_threads=False, pre_buffer=False)
    require(
        len(original) == info["rows"] > 0 and original["batch_id"].unique().to_pylist() == [info["batch_id"]],
        "DWS snapshot mismatch",
    )
    files = {"feed/input.json": FEED / "input.json", "feed/observations.ndjson": obs}
    if indicator_rows:
        files["feed/indicators.ndjson"] = indicators
    versions, sources, codes = {}, set(), {}
    with obs.open(encoding="utf8") as stream:
        for row in aligned(stream, original):
            sources.add(row["source_file_id"])
            key = (row["wind_code"], row["measure"], row["unit"])
            v = row["model_version"]
            require(codes.setdefault(key[0], (key, v)) == (key, v), "Changed series identity or model")
            if v:
                require(versions.setdefault(v, key) == key, "Reused model across assets")
    if indicator_rows:
        previous = None
        count = 0
        with indicators.open(encoding="utf8") as stream:
            for line in stream:
                row = json.loads(line)
                require(
                    row.get("kind") == "market_indicator"
                    and row.get("indicator_code") == "commodity_futures_turnover"
                    and re.fullmatch(SHA, row["batch_id"])
                    and re.fullmatch(SHA, row["source_file_id"])
                    and row["unit"] == "万亿元"
                    and isinstance(row["source_row"], int)
                    and row["source_row"] >= 2,
                    "Invalid market indicator feed",
                )
                day = row["observation_date"]
                require(previous is None or day > previous, "Unsorted or duplicate market indicator")
                previous = day
                count += 1
        require(count == indicator_rows, "Market indicator count mismatch")
    require(len(versions) == info["models"] and len(codes) == info["assets"], "Invalid snapshot summary")
    for v, key in sorted(versions.items()):
        require(re.fullmatch(SHA, v), "Bad model ID")
        model = FEED / "models" / (v + ".json")
        require(v == file_hash(model), "Bad frozen model")
        params = json.loads(model.read_text())
        require(tuple(params[k] for k in ("wind_code", "measure", "unit")) == key, "Wrong frozen model")
        files["feed/models/" + model.name] = model
    if (RULES / "rule.json").is_file():
        require(
            file_hash(RULES / "rule.json") == (RULES / "rule.sha256").read_text().strip(), "Bad risk rule"
        )
        for key in ("rule.json", "rule.sha256"):
            files["rules/" + key] = RULES / key
    # Only the originals referenced by observed source hashes are eligible.
    for path in sorted(MARKET.glob("*.csv")):
        sha = file_hash(path)
        if sha in sources:
            files["ods/" + sha + ".csv"] = path
            sources.remove(sha)
    require(not sources, f"Missing {len(sources)} source CSVs")
    resolved = temp / "resolved.parquet"
    pq.write_table(original, resolved, compression="zstd")
    files["observations/resolved.parquet"] = resolved
    files["dws/" + dws.name] = dws
    return info, files


def pack(s3):
    check_access(s3)
    known = set(objects(s3))
    with tempfile.TemporaryDirectory() as work:
        info, files = inputs(Path(work))
        entries = {}
        uploaded = 0
        # Transfer one blob and one part at a time. A host bind mount need not serve concurrent seeks.
        transfer = TransferConfig(multipart_threshold=CHUNK, multipart_chunksize=CHUNK, use_threads=False)
        for name, path in sorted(files.items()):
            sha = file_hash(path)
            key = "blobs/" + sha
            if key not in known:
                if path.stat().st_size >= CHUNK:
                    # Stream large files off Desktop shares in bounded reads before signing and retrying parts.
                    with tempfile.TemporaryDirectory(dir=work) as stage:
                        copy = Path(stage) / "blob"
                        with path.open("rb") as src, copy.open("xb") as dst:
                            shutil.copyfileobj(src, dst, length=256 * 1024)
                        require(file_hash(copy) == sha, "Archive input changed during transfer")
                        s3.upload_file(str(copy), BUCKET, key, Config=transfer)
                else:
                    s3.upload_file(str(path), BUCKET, key, Config=transfer)
                uploaded += 1
            entries[name] = {"sha256": sha, "bytes": path.stat().st_size}
            if name.startswith("ods/"):
                entries[name]["name"] = path.name
        doc = {"schema": "guoyuan-replay-archive-v1", "input": info, "files": entries}
        raw = json.dumps(doc, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        version = hashlib.sha256(raw).hexdigest()
        # Publish the manifest only when every object has been read back and checked.
        verify(s3, doc)
        key = "manifests/" + version + ".json"
        if key not in known:
            s3.put_object(Bucket=BUCKET, Key=key, Body=raw, ContentType="application/json")
        require(read_object(s3, key) == raw, "Manifest mismatch")
        print(json.dumps({"archive": version, "new_blobs": uploaded, "rows": info["rows"]}))


def load(s3, version):
    require(re.fullmatch(SHA, version or ""), "Provide the archive SHA-256")
    raw = read_object(s3, "manifests/" + version + ".json")
    require(hashlib.sha256(raw).hexdigest() == version, "Manifest hash mismatch")
    doc = json.loads(raw)
    require(doc["schema"] == "guoyuan-replay-archive-v1", "Incompatible manifest")
    return doc


def verify(s3, doc, target=None):
    known = set(objects(s3))
    names = doc["files"]
    allowed = rf"(?:feed/(?:input\.json|observations\.ndjson|indicators\.ndjson|models/{SHA}\.json)|rules/rule\.(?:json|sha256))"
    multipart = 0
    require("feed/input.json" in names and "feed/observations.ndjson" in names, "Missing feed")
    if int(doc["input"].get("indicator_rows", 0)):
        require("feed/indicators.ndjson" in names, "Missing market indicator feed")
    for name, entry in names.items():
        sha = entry["sha256"]
        require(re.fullmatch(SHA, sha) and "blobs/" + sha in known, "Missing object")
        obj = s3.get_object(Bucket=BUCKET, Key="blobs/" + sha)
        require(obj["ContentLength"] == entry["bytes"], "Unexpected object length")
        if "-" in obj["ETag"]:
            multipart += 1
        digest = hashlib.sha256()
        out = None
        try:
            if target is not None and re.fullmatch(allowed, name):
                path = target / name
                path.parent.mkdir(exist_ok=True, parents=True)
                out = path.open("xb")
            with obj["Body"] as data:
                for part in iter(lambda: data.read(1024 * 1024), b""):
                    digest.update(part)
                    if out:
                        out.write(part)
        finally:
            if out:
                out.close()
        require(digest.hexdigest() == sha, "Object digest mismatch")
    print(
        json.dumps(
            {
                "verified": len(names),
                "originals": sum(n.startswith("ods/") for n in names),
                "multipart_etags": multipart,
                "bytes": sum(x["bytes"] for x in names.values()),
            }
        )
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["pack", "verify", "restore"])
    parser.add_argument("version", nargs="?")
    args = parser.parse_args()
    s3 = client()
    if args.mode == "pack":
        pack(s3)
        return
    doc = load(s3, args.version)
    if args.mode == "verify":
        verify(s3, doc)
        return
    # A fresh content-addressed directory. Never write into an existing user's snapshot.
    root = Path("/restore")
    destination = root / args.version
    require(not destination.exists(), "Already restored. Choose a new empty target.")
    with tempfile.TemporaryDirectory(dir=root) as work:
        temp = Path(work) / "data"
        temp.mkdir()
        verify(s3, doc, temp)
        temp.rename(destination)
    print("Restored feed and optional rules under", args.version)


if __name__ == "__main__":
    main()
