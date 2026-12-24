# /// script
# requires-python = ">=3.12"
# dependencies = ["pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Compare a fresh replay database with independently built Python daily features and frozen states."""

import argparse
import gzip
import json
import math
import subprocess
from contextlib import contextmanager
from decimal import Decimal
from pathlib import Path

import pyarrow.parquet as pq

MATCH = [
    "batch_id",
    "measure",
    "unit",
    "source_line",
    "source_file_id",
    "feature_version",
    "window_status",
    "sample_count",
    "change_unit",
    "breakout",
]
FLOATS = [
    "return_1d",
    "yield_change_1d_bp",
    "volatility_20",
    "momentum_20",
    "drawdown_20",
    "reversal_5",
    "ma_20",
    "trend_20",
    "upper_20",
    "lower_20",
]
KEY = ["wind_code", "trade_date"]


def index(path, fields):
    data = {}
    table = pq.read_table(path, columns=KEY + fields)
    for part in table.to_batches(max_chunksize=4096):
        for row in part.to_pylist():
            key = (row["wind_code"], row["trade_date"].isoformat())
            if key in data:
                raise ValueError(f"Duplicate reference row {key}")
            data[key] = row
    return data


@contextmanager
def stream(path):
    if path:
        with gzip.open(path, "rt", encoding="utf8") as f:
            yield f
        return
    sql = "SELECT * FROM guoyuan.daily FINAL SETTINGS output_format_json_quote_decimals=1 FORMAT JSONEachRow"
    cmd = [
        "docker",
        "compose",
        "-f",
        "docker-compose.stream.yml",
        "exec",
        "-T",
        "clickhouse",
        "clickhouse-client",
        "--query",
        sql,
    ]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True, encoding="utf8") as proc:
        try:
            yield proc.stdout
        except BaseException:
            proc.terminate()
            raise
        if proc.wait():
            raise RuntimeError("ClickHouse query failed")


def compare(folder, lines):
    daily = index(folder / "dws_asset_daily.parquet", MATCH + FLOATS + ["value"])
    states = index(
        folder / "ads_market_regime.parquet",
        ["state", "state_name", "model_version", "distance", "separation"],
    )
    maxima = dict.fromkeys(FLOATS + ["distance", "separation"], 0.0)
    counts = {"rows": len(daily), "states": len(states)}
    codes = set()
    for line in lines:
        result = json.loads(line)
        key = (result["wind_code"], result["trade_date"])
        codes.add(key[0])
        expected = daily.pop(key, None)
        if expected is None:
            raise ValueError(f"Unexpected or duplicate logical row {key}")
        if Decimal(str(result["value"])) != expected["value"]:
            raise ValueError(f"Decimal value differs {key}")
        state = states.pop(key, {})
        expected.update(state)
        for k in MATCH + ["state", "state_name", "model_version"]:
            if result.get(k) != expected.get(k):
                raise ValueError(f"{key} {k} expected {expected.get(k)}, got {result.get(k)}")
        for k in maxima:
            left, right = expected.get(k), result.get(k)
            if left is None and right is None:
                continue
            if left is None or right is None or not math.isclose(left, right, abs_tol=1e-10, rel_tol=1e-12):
                raise ValueError(f"{key} {k} expected {left}, got {right}")
            maxima[k] = max(maxima[k], abs(left - right))
    if daily or states or not codes:
        raise ValueError(f"Missing {len(daily)} daily records and {len(states)} states")
    return {**counts, "assets": len(codes), "max_absolute_error": maxima, "mismatches": 0}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected", type=Path, required=True)
    parser.add_argument("--export", type=Path, help="Optional gzip of the JSONEachRow result")
    args = parser.parse_args()
    with stream(args.export) as rows:
        print(json.dumps(compare(args.expected, rows), indent=2))
