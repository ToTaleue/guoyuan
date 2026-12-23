# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Rebuild equal-asset attribution directly from frozen PCA axes, centers and the offline daily table."""

import argparse
import json
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

import numpy as np
import pyarrow.parquet as pq


def require(condition, detail):
    if not condition:
        raise AssertionError(detail)


def prediction_weights(asset, model):
    x = np.column_stack([asset[k].to_numpy() for k in model["features"]])
    z = (x - model["mean"]) / model["scale"]
    axes, centers = np.asarray(model["axes"]), np.asarray(model["centers"])
    projected = z @ axes.T
    dist = ((projected[:, None, :] - centers) ** 2).sum(axis=2)
    closest = np.argsort(dist, kind="stable")[:, :2]
    a, b = centers[closest[:, 0]] @ axes, centers[closest[:, 1]] @ axes
    # Difference of two squared distances, expanded rather than read from the stream.
    absolute = np.abs((a - b) * (2 * z - a - b))
    sums = absolute.sum(axis=1)
    keep = np.isfinite(sums) & (sums > 0)
    return keep, absolute[keep] / sums[keep, None]


def verify(directory, port):
    models = json.loads((directory / "models.json").read_bytes())
    frame = pq.read_table(directory / "dws_asset_daily.parquet").sort_by(
        [("wind_code", "ascending"), ("trade_date", "ascending")]
    )
    batch, = frame["batch_id"].unique().to_pylist()
    client = build_opener(ProxyHandler({}))
    series = defaultdict(list)
    offset = 0
    for code, size in sorted(Counter(frame["wind_code"].to_pylist()).items()):
        asset = frame.slice(offset, size)
        offset += size
        model = models[code]
        trained = date.fromisoformat(model["train_end"])
        indices = [n for n, (d, status) in enumerate(zip(
            asset["trade_date"].to_pylist(), asset["window_status"].to_pylist(), strict=True
        )) if d > trained and status == "ok"]
        if not indices:
            continue
        asset = asset.take(indices)
        keep, weights = prediction_weights(asset, model)
        dates = asset["trade_date"].to_numpy()[keep]
        series[model["feature_version"]].append((dates, weights, model["features"]))

    result = {}
    for cutoff in ("2023-12-31", "2024-12-31", "2299-12-31"):
        params = urlencode({"batch": batch, "asOf": cutoff})
        with client.open("http://127.0.0.1:" + str(port) + "/api/stream/importance?" + params, timeout=20) as r:
            rows = json.load(r)
        expected = {}
        for version, assets in series.items():
            totals = Counter()
            dates = []
            for days, weights, keys in assets:
                mask = days <= np.datetime64(cutoff)
                if mask.any():
                    totals.update(dict(zip(keys, weights[mask].mean(axis=0), strict=True)))
                    dates.append(days[mask])
            if not dates:
                continue
            all_days = np.concatenate(dates)
            for key, total in totals.items():
                expected[version, key] = total / len(dates)
            for entry in rows:
                if entry["feature_version"] != version:
                    continue
                require(entry["batch_id"] == batch and entry["asset_count"] == len(dates), "Scope changed")
                require(entry["model_count"] == len(dates), "Unexpected model count")
                require(entry["sample_count"] == len(all_days), "Wrong sample count")
                require(entry["first_trade_date"] == str(all_days.min()), "Wrong start date")
                require(entry["last_trade_date"] == str(all_days.max()), "Wrong cutoff")
        actual = {(r["feature_version"], r["feature_key"]): r["importance_share"] for r in rows}
        require(len(rows) == len(expected) and actual.keys() == expected.keys(), "Different features")
        for field, value in actual.items():
            np.testing.assert_allclose(value, expected[field], atol=1e-11, rtol=1e-11)
        result[cutoff] = {"fields": len(rows), "samples": rows[0]["sample_count"] if rows else 0,
                          "max_error": max((abs(value - expected[key]) for key, value in actual.items()), default=0)}
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected", type=Path, required=True)
    parser.add_argument("--port", type=int, default=18765)
    args = parser.parse_args()
    print(json.dumps(verify(args.expected, args.port), indent=2))
