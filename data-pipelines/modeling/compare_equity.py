# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Expanding-window A-share regime ablations and a frozen two-model holdout."""

import argparse
import json
from datetime import date
from pathlib import Path
from statistics import fmean

from regime.batch import compare_equities, dws_groups
from regime.features import EQUITIES, equity_group, equity_inputs
from regime.inputs import check, sha256
from regime.model import EQUITY, PRICE, fit, predict

FINAL = {"v1": PRICE, "equity": EQUITY}
VARIANTS = {
    **FINAL,
    **{f"without_{field}": tuple(k for k in EQUITY if k != field) for field in EQUITY[2:]},
}
LABELS = ("偏空", "震荡／分化", "偏多")


def observations(days, prices, labels):
    """Ignore incomplete horizons, never bridge a missing vote or a fold boundary."""
    previous = None
    for i, day in enumerate(days):
        if day not in labels:
            previous = None
            continue
        reference, state = labels[day]
        horizon = days[i + 1 : i + 6]
        worst = None
        if len(horizon) == 5 and all(d in labels for d in horizon):
            # Equal initial weights, no rebalancing. Only this diagnostic sees future prices.
            worst = min(fmean(prices[c][d] / prices[c][day] for c in EQUITIES) for d in horizon)
        yield reference, state, previous is not None and state != previous, worst
        previous = state


def summarize(rows):
    check(rows, "No comparable equity dates")
    matrix = [[0] * 3 for _ in LABELS]
    for ref, state, _, _ in rows:
        matrix[LABELS.index(ref)][LABELS.index(state)] += 1
    hits = sum(row[i] for i, row in enumerate(matrix))
    recalls = [row[i] / sum(row) for i, row in enumerate(matrix) if sum(row)]
    bearish = sum(row[0] for row in matrix)
    result = {
        "days": len(rows),
        "agreed": hits,
        "agreement": hits / len(rows),
        "confusion": matrix,
        "macro_recall": fmean(recalls) if len(recalls) == 3 else None,
        "bear_precision": matrix[0][0] / bearish if bearish else None,
        "bear_recall": matrix[0][0] / sum(matrix[0]) if sum(matrix[0]) else None,
        "switches": sum(r[2] for r in rows),
    }
    for key, bear in (("bear", True), ("other", False)):
        values = [v for _, state, _, v in rows if v is not None and (state == LABELS[0]) == bear]
        hits = sum(v < 0.98 for v in values)
        result[key + "_forward_5d"] = {
            "eligible": len(values),
            "mean_min_return": fmean(values) - 1 if values else None,
            "below_minus_2pct": hits,
            "rate": hits / len(values) if values else None,
        }
    return result


def score(series, group, prices, models, start, end):
    sample = [r for r in group if start <= r["trade_date"] <= end]
    states = {}
    for code, model in models.items():
        rows = [
            r for r in series[code]
            if start <= r["trade_date"] <= end and r.get("macd_scaled_dif") is not None
        ]
        for row, p in zip(rows, predict(model, rows), strict=True):
            states[code, row["trade_date"]] = p
    compared, _ = compare_equities(sample, states, end)
    labels = {r["trade_date"]: (r["reference_label"], r["model_label"]) for r in compared}
    return list(observations([r["trade_date"] for r in sample], prices, labels))


def compare(series):
    check(set(series) == set(EQUITIES), "Expected all four equity indices")
    for rows in series.values():
        equity_inputs(rows)
    group = list(equity_group(series))
    prices = {c: {r["trade_date"]: float(r["value"]) for r in rows} for c, rows in series.items()}
    folds, pooled, frozen = {}, {name: [] for name in VARIANTS}, {}
    for year in range(2019, 2025):
        cutoff = date(year - 1, 12, 31)
        training = {c: [r for r in rows if r["trade_date"] <= cutoff] for c, rows in series.items()}
        fold = folds[str(year)] = {}
        for name, fields in VARIANTS.items():
            models = {c: fit(rows, cutoff, names=fields) for c, rows in training.items()}
            check(all(models.values()), f"Insufficient training data before {year} for {name}")
            rows = score(series, group, prices, models, date(year, 1, 1), date(year, 12, 31))
            pooled[name].extend(rows)
            fold[name] = summarize(rows)
            if year == 2024 and name in FINAL:
                frozen[name] = models
    # Reuse the exact 2024 models. No refit or feature selection on the held-out period.
    start, end = date(2025, 1, 1), group[-1]["trade_date"]
    test = {name: summarize(score(series, group, prices, models, start, end)) for name, models in frozen.items()}
    summary = {name: summarize(rows) for name, rows in pooled.items()}
    for name, result in summary.items():
        recalls = [fold[name]["macro_recall"] for fold in folds.values()]
        result["mean_annual_macro_recall"] = fmean(recalls) if None not in recalls else None
    return {
        "confusion_order": LABELS,
        "features": VARIANTS,
        "validation": {"years": folds, "pooled": summary},
        "test": {
            "train_end": "2023-12-31",
            "start": start.isoformat(),
            "end": end.isoformat(),
            "model_versions": {name: {c: m["model_version"] for c, m in ms.items()} for name, ms in frozen.items()},
            "results": test,
        },
    }


def run(daily, output):
    check(not output.exists(), "Choose a new report file")
    source = daily / "dws_asset_daily.parquet"
    series = {}
    for rows in dws_groups(source):
        code = rows[0]["wind_code"]
        if code in EQUITIES:
            check(code not in series and rows[0]["measure"] == "close", f"Invalid index series: {code}")
            series[code] = rows
    result = compare(series)
    result["dws_sha256"] = sha256(source)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--daily-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = run(args.daily_dir, args.output)
    print(json.dumps(report["test"]["results"], indent=2))
