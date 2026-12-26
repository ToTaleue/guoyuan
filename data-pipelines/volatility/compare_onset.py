# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5","pyarrow==26.0.1","tzdata==2026.6"]
# ///
"""Offline ablation of lagged market context. No fitting or evaluation after 2024."""

import argparse
import json
from datetime import date
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
from evaluation import read_rule
from onset_review import fold, summarize
from risk import VALID, load, require


def read(folder, name, day, columns):
    t = pq.read_table(
        folder / f"{name}.parquet", columns=[day, *columns],
        filters=[(day, "<=", date.fromisoformat(str(VALID)))],
    ).sort_by([(day, "ascending")])
    dates = t[day].to_numpy()
    require(len(dates) and dates.max() <= VALID and np.all(dates[1:] > dates[:-1]), f"Invalid {name} dates")
    return dates, [t[key].to_numpy().astype(float) for key in columns]


def drop(values, lag=5):
    result = np.full(len(values), np.nan)
    result[lag:] = values[:-lag] - values[lag:]
    return result


def prior(dates, values, days):
    """Exclude the same business date. Keep missing and stale groups distinguishable from zero."""
    i = np.searchsorted(dates, days, side="left") - 1
    data = values[i].copy()
    missing = (i < 0) | (days - dates[i] > np.timedelta64(5, "D")) | ~np.isfinite(data).all(axis=1)
    data[missing] = 0
    return np.column_stack((data, missing))


def context(folder):
    equity, (momentum, rsi, corr, appetite) = read(
        folder, "dws_cn_equity", "trade_date",
        ["positive_momentum_count", "strong_rsi_count", "mean_correlation_60", "risk_appetite_20"],
    )
    commodity, (liq,) = read(folder, "dws_commodity_liquidity", "observation_date", ["liquidity_20"])
    # Four benchmark indices, two votes per index. This is a proxy, not full constituent breadth.
    breadth = (momentum + rsi) / 8
    return {
        "breadth": (equity, np.column_stack((
            1 - breadth, drop(breadth), np.maximum(drop(breadth, 1), 0), np.clip(-10 * appetite, -1, 1),
        ))),
        "correlation": (equity, np.column_stack((corr, -10 * drop(corr), np.abs(10 * drop(corr, 1))))),
        "liquidity": (commodity, np.clip(np.column_stack((-liq, drop(liq), drop(liq, 1))), -1, 1)),
    }


def compare(folder, rules):
    rule, sha = read_rule(rules)
    require("onset" in rule, "A frozen discovery profile is required")
    universe = load(folder / "dws_asset_daily.parquet", through=VALID)
    groups = context(folder)
    threshold = rule["onset"]["threshold"]
    result = {}
    for name, keys in {"single": (), **{k: (k,) for k in groups}, "all": tuple(groups)}.items():
        def features(days, selected=keys):
            return np.column_stack([prior(*groups[k], days) for k in selected])

        yearly, pooled = {}, []
        for year in range(2022, 2025):
            parts, weights = fold(universe, year, rule, features if keys else None)
            if not keys and year == 2024:
                require(np.allclose(weights, rule["onset"]["coefficients"], rtol=0, atol=1e-10),
                        "Training inputs differ from frozen rule")
            yearly[str(year)] = summarize(parts, rule, threshold)
            pooled.extend(parts)
        result[name] = {"by_year": yearly, "pooled": summarize(pooled, rule, threshold)}
    return {
        "rule_sha256": sha, "end": str(VALID), "threshold": threshold, "variants": result,
        "lag_calendar_days": [1, 5], "verified_availability": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--daily-dir", type=Path, required=True)
    parser.add_argument("--rule-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    require(not args.output.exists(), "Output already exists")
    result = compare(args.daily_dir, args.rule_dir)
    with args.output.open("x", encoding="utf8") as dest:
        json.dump(result, dest, indent=2, allow_nan=False)
    print("variant extra hits added fresh_before never_watched")
    for name, variant in result["variants"].items():
        r = variant["pooled"]
        print(name, r["extra"]["signals"], r["extra"]["hits"], r["added"], r["fresh_before"], r["never_watched"])


if __name__ == "__main__":
    main()
