# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Produce aggregate-only research results plus local audit files. No live model is changed."""

import argparse
import hashlib
import json
import shutil
import uuid
from pathlib import Path

import allocation
import pyarrow.parquet as pq
import reminders

VERSION = "guoyuan-research-v1"


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def run(daily, rules, output):
    if output.exists():
        raise ValueError("Choose an unused research output directory")
    manifest = json.loads((daily / "manifest.json").read_bytes())
    for name in ("dws_asset_daily.parquet", "dws_cn_equity.parquet", "ads_cn_equity_regime.parquet"):
        if sha(daily / name) != manifest["files"][name]["sha256"]:
            raise ValueError("Damaged research input " + name)
    (batch,) = (
        pq.read_table(daily / "dws_asset_daily.parquet", columns=["batch_id"])["batch_id"]
        .unique()
        .to_pylist()
    )
    stage = output.with_name(".research-" + uuid.uuid4().hex)
    stage.mkdir(parents=True)
    try:
        summary = {
            "version": VERSION,
            "batch_id": batch,
            "daily_manifest_sha256": sha(daily / "manifest.json"),
            "alerts": reminders.research(daily, rules, stage / "selection.json"),
            "allocation": allocation.research(daily, stage / "allocation.csv"),
        }
        files = ["selection.json", "allocation.csv"]
        if "calm_review" in summary["alerts"]["test"]:
            files.extend(("calm-review.csv", "calm-outcomes.csv"))
        summary["audit"] = {name: sha(stage / name) for name in files}
        # Mount only the aggregate artifact into the query service.
        public = stage / "summary"
        public.mkdir()
        report = public / "research.json"
        report.write_text(json.dumps(summary, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf8")
        (public / "research.sha256").write_text(sha(report) + "\n", encoding="ascii")
        stage.rename(output)
    except BaseException:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--daily-dir", type=Path, required=True)
    parser.add_argument("--rule-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = run(args.daily_dir, args.rule_dir, args.output)
    print(
        json.dumps(
            {
                "version": VERSION,
                "alerts": result["alerts"]["test"],
                "allocation": {k: v["5"]["test"] for k, v in result["allocation"]["results"].items()},
            },
            indent=2,
        )
    )
