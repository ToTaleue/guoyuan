# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Independent full-file parity checks. Run against a single, completed warehouse replay."""

import argparse
import io
import json
import re
import subprocess
import sys
from collections import Counter
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

import numpy as np
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "data-pipelines" / "modeling"))
from regime.features import EQUITIES, ema


def query(project, sql):
    if not re.fullmatch("[a-z0-9][a-z0-9_-]+", project):
        raise ValueError("Expected an explicit Compose project")
    command = [
        "docker",
        "compose",
        "-p",
        project,
        "-f",
        "docker-compose.stream.yml",
        "exec",
        "-T",
        "clickhouse",
        "clickhouse-client",
        "--query",
        sql + " FORMAT Parquet",
    ]
    return pq.read_table(io.BytesIO(subprocess.check_output(command)))


def same(name, observed, expected, *, absolute=1e-10):
    try:
        np.testing.assert_allclose(
            np.asarray(observed, dtype=float),
            np.asarray(expected, dtype=float),
            rtol=1e-11,
            atol=absolute,
            equal_nan=True,
            err_msg=name,
        )
    except AssertionError as e:
        raise AssertionError(name) from e


def compare_groups(folder, project, batch):
    def index(name, date="trade_date"):
        table = pq.read_table(folder / ("dws_" + name + ".parquet"))
        return {r[date]: r for r in table.to_pylist()}

    equity = index("cn_equity")
    curve = index("cn_curve")
    liquidity = index("commodity_liquidity", "observation_date")
    expected = equity.keys() | curve.keys() | liquidity.keys()
    actual = query(
        project,
        """
        SELECT * REPLACE(toString(batch_id) AS batch_id)
        FROM guoyuan.market_group FINAL ORDER BY trade_date
    """,
    ).to_pylist()
    if [r["trade_date"] for r in actual] != sorted(expected):
        raise AssertionError("Missing, extra or duplicate group dates")
    counts = Counter()
    for row in actual:
        day = row["trade_date"]
        if row["batch_id"] != batch or row["group_version"] != "guoyuan-groups-v1":
            raise AssertionError(f"unexpected batch or version at {day}")
        if tuple(row["equity_codes"]) != EQUITIES:
            raise AssertionError("Changed matrix order")
        for source, fields in [
            (equity, ["correlation_60", "covariance_60", "mean_correlation_60", "risk_appetite_20"]),
            (curve, ["spread_10y_1y_bp", "spread_5y_1y_bp", "spread_30y_10y_bp"]),
            (liquidity, ["turnover_trillion", "liquidity_20"]),
        ]:
            for field in fields:
                expected_value = source.get(day, {}).get(field)
                if field in ("correlation_60", "covariance_60") and expected_value is None:
                    expected_value = [None] * 16
                same(f"{field} {day}", row[field], expected_value, absolute=1e-12)
                counts[field] += source.get(day, {}).get(field) is not None
        if day in equity and row["sample_count"] != equity[day]["sample_count"]:
            raise AssertionError(f"alignment count at {day}")
        if day in liquidity:
            for name in ["source_file_id", "source_sheet", "source_column", "source_row"]:
                if row["turnover_" + name] != liquidity[day][name]:
                    raise AssertionError(f"turnover lineage {name} at {day}")
    return {"days": len(actual), **counts}


def technical(series):
    dif = ema(series, 12) - ema(series, 26)
    dea = np.full(len(series), np.nan)
    dea[25:] = ema(dif[25:], 9)
    gap = dif - dea
    prev = np.roll(gap, 1)
    cross = np.where(
        np.isfinite(prev) & np.isfinite(gap),
        ((gap > 0) & (prev <= 0)).astype(int) - ((gap < 0) & (prev >= 0)).astype(int),
        np.nan,
    )
    rsi = np.full(len(series), np.nan)
    changes = np.diff(series)
    if len(changes) >= 14:
        gains = np.maximum(changes, 0)
        losses = -np.minimum(changes, 0)
        g, loss = gains[:14].mean(), losses[:14].mean()
        for i in range(14, len(series)):
            if i > 14:
                g += (gains[i - 1] - g) / 14
                loss += (losses[i - 1] - loss) / 14
            rsi[i] = 100 * g / (g + loss) if g + loss else 50
    mid = np.full(len(series), np.nan)
    width = mid.copy()
    if len(series) >= 20:
        values = np.lib.stride_tricks.sliding_window_view(series, 20)
        mid[19:] = np.mean(values, axis=1)
        width[19:] = 2 * np.std(values, axis=1, ddof=0)
    return {
        "ema_12": ema(series, 12),
        "ema_26": ema(series, 26),
        "ema_50": ema(series, 50),
        "macd_dif": dif,
        "macd_dea": dea,
        "macd_hist_2x": 2 * gap,
        "macd_cross": cross,
        "rsi_14": rsi,
        "bollinger_mid_20": mid,
        "bollinger_upper_20": mid + width,
        "bollinger_lower_20": mid - width,
    }


def risk_series(asset, price):
    changes = asset["return_1d" if price else "yield_change_1d_bp"].to_numpy()
    vol = asset["volatility_20"].to_numpy()
    negative = np.full(len(vol), np.nan)
    rank = negative.copy()
    if len(vol) >= 20:
        windows = np.lib.stride_tricks.sliding_window_view(changes, 20)
        negative[19:] = np.sqrt((np.minimum(windows, 0) ** 2).mean(axis=1))
    if len(vol) >= 252:
        windows = np.lib.stride_tricks.sliding_window_view(vol, 252)
        last = windows[:, -1:]
        ties = np.abs(windows - last) <= 1e-12 * np.maximum(windows, last)
        ranks = ((windows < last) & ~ties).mean(axis=1) + 0.5 * ties.mean(axis=1)
        rank[251:] = np.where(np.isfinite(windows).all(axis=1), ranks, np.nan)
    return {"downside_volatility_20": negative, "volatility_percentile_252": rank}


def compare_daily(market, project):
    columns = [*technical(np.arange(50)), "downside_volatility_20", "volatility_percentile_252"]
    result = query(
        project,
        f"""
        SELECT toString(batch_id) AS batch_id, wind_code, trade_date, indicator_version, measure, unit, value,
               feature_version, sample_count, window_status, source_available_at, available_at,
               {", ".join(columns)}
        FROM guoyuan.daily FINAL ORDER BY wind_code, trade_date
    """,
    )
    for col in ("wind_code", "trade_date", "batch_id", "measure", "unit", "value",
                "feature_version", "sample_count", "window_status"):
        if result[col].to_pylist() != market[col].to_pylist():
            raise AssertionError(f"Inconsistent {col}")
    for col in ("source_available_at", "available_at"):
        times = [datetime.fromisoformat(v) if v is not None else None for v in result[col].to_pylist()]
        if times != market[col].to_pylist():
            raise AssertionError(f"Inconsistent {col}")
    if set(result["indicator_version"].to_pylist()) != {"guoyuan-indicators-v1"}:
        raise AssertionError("Unexpected indicator version")
    counts = Counter()
    counts["unknown_availability"] = result["available_at"].null_count
    counts.update(Counter(result["window_status"].to_pylist()))
    offset = 0
    for code, size in sorted(Counter(market["wind_code"].to_pylist()).items()):
        asset = market.slice(offset, size)
        values = np.array(asset["value"].to_pylist(), dtype=float)
        price = asset["measure"][0].as_py() == "close"
        expected = technical(values) if price else {}
        expected.update(risk_series(asset, price))
        counts["priced_assets"] += price
        for key in columns:
            observed = result[key].slice(offset, size).to_numpy()
            same(f"{code} {key}", observed, expected.get(key, np.full(size, np.nan)))
            counts[key] += int(np.isfinite(observed).sum())
            if key == "macd_cross":
                counts["bullish"] += int((observed == 1).sum())
                counts["bearish"] += int((observed == -1).sum())
        offset += size
    return {"rows": offset, **counts}


def compare_votes(folder, port, batch, expected_count):
    """Page over the live query API, including market days where no vote should be emitted."""
    client = build_opener(ProxyHandler({}))
    equity = {r["trade_date"]: r for r in pq.read_table(folder / "dws_cn_equity.parquet").to_pylist()}
    states = {r["trade_date"]: r for r in pq.read_table(folder / "ads_cn_equity_regime.parquet").to_pylist()}
    base = f"http://127.0.0.1:{port}/api/stream/groups?"
    params = {"batch": batch, "votes": "true", "limit": 600}
    last = date.max
    counts = Counter()
    while True:
        with client.open(base + urlencode(params), timeout=20) as response:
            page = json.load(response)
        for row in page:
            day = date.fromisoformat(row["trade_date"])
            if day >= last or row["batch_id"] != batch:
                raise AssertionError(f"Unexpected page scope at {day}")
            last = day
            seen = row["equity_votes"]
            members = seen["members"]
            target = equity.get(day, {})
            inference = states.get(day, {})
            if tuple(v["wind_code"] for v in members) != EQUITIES:
                raise AssertionError(f"Changed vote order at {day}")
            if [v["reference_vote"] for v in members] != target.get("votes", [None] * 4):
                raise AssertionError(f"Unexpected technical votes at {day}")
            if seen["reference_label"] != target.get("reference_label") or seen[
                "model_label"
            ] != inference.get("model_label"):
                raise AssertionError(f"Unexpected vote outcome at {day}")
            if inference:
                if "context_version" in inference:
                    for field in ("context_label", "context_reason", "context_version"):
                        if seen.get(field) != inference[field]:
                            raise AssertionError(f"Changed equity confirmation {day} {field}")
                    for field in ("positive_momentum_count", "strong_rsi_count"):
                        if seen.get(field) != target[field]:
                            raise AssertionError(f"Changed breadth {day} {field}")
                    counts["context_days"] += 1
                if [v["state"] for v in members] != inference["states"] or [
                    v["model_version"] for v in members
                ] != inference["model_versions"]:
                    raise AssertionError(f"Unexpected model votes or versions at {day}")
                counts[inference["split"] + "_agreement"] += seen["model_label"] == seen["reference_label"]
            counts["reference_days"] += seen["reference_label"] is not None
            counts["model_days"] += seen["model_label"] is not None
            counts["days"] += 1
        if len(page) < params["limit"]:
            break
        params["before"] = last.isoformat()
    if counts["days"] != expected_count or counts["model_days"] != len(states):
        raise AssertionError("Missing group or comparison dates")
    return dict(counts)


def verify(folder, project, port=None):
    market = pq.read_table(folder / "dws_asset_daily.parquet").sort_by(
        [("wind_code", "ascending"), ("trade_date", "ascending")]
    )
    (batch,) = set(market["batch_id"].to_pylist())
    groups = compare_groups(folder, project, batch)
    result = {"groups": groups, "indicators": compare_daily(market, project), "mismatches": 0}
    if port is not None:
        result["votes"] = compare_votes(folder, port, batch, groups["days"])
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--expected", required=True, type=Path)
    parser.add_argument("--port", type=int, help="Also compare all equity votes through the standalone API")
    args = parser.parse_args()
    print(json.dumps(verify(args.expected, args.project, args.port), indent=2))
