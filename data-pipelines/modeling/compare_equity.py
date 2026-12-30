# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Expanding-window ablations and a frozen comparison of raw and confirmed equity votes."""

import argparse
import json
from datetime import date
from pathlib import Path
from statistics import fmean

from regime.batch import compare_equities, dws_groups
from regime.features import (
    CONTEXT_VERSION,
    EQUITIES,
    confirm_equity,
    equity_group,
    equity_inputs,
)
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
    bullish = sum(row[2] for row in matrix)
    result = {
        "days": len(rows),
        "agreed": hits,
        "agreement": hits / len(rows),
        "confusion": matrix,
        "macro_recall": fmean(recalls) if len(recalls) == 3 else None,
        "bear_precision": matrix[0][0] / bearish if bearish else None,
        "bear_recall": matrix[0][0] / sum(matrix[0]) if sum(matrix[0]) else None,
        "bull_precision": matrix[2][2] / bullish if bullish else None,
        "bull_recall": matrix[2][2] / sum(matrix[2]) if sum(matrix[2]) else None,
        "switches": sum(r[2] for r in rows),
    }
    for key, states in (("bear", LABELS[:1]), ("other", LABELS[1:]), ("bull", LABELS[2:])):
        values = [v for _, state, _, v in rows if v is not None and state in states]
        hits = sum(v < 0.98 for v in values)
        result[key + "_forward_5d"] = {
            "eligible": len(values),
            "mean_min_return": fmean(values) - 1 if values else None,
            "below_minus_2pct": hits,
            "rate": hits / len(values) if values else None,
        }
    return result


def score(series, group, prices, models, start, end, name, *, ablate=False):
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
    days = [r["trade_date"] for r in sample]
    by_day = {r["trade_date"]: r for r in sample}
    labels = {name: {}}
    for row in compared:
        day, ref = row["trade_date"], row["reference_label"]
        labels[name][day] = ref, row["model_label"]
        if name != "equity":
            continue
        labels.setdefault("context", {})[day] = ref, row["context_label"]
        if ablate:
            # Disable one gate at a time on the same dates. Never fill missing inputs.
            for key, relaxed in (
                ("breadth", {"positive_momentum_count": 4, "strong_rsi_count": 4}),
                ("correlation", {"mean_correlation_60": 1.0}),
                ("appetite", {"risk_appetite_20": 0.0}),
            ):
                g = by_day[day]
                if row["context_reason"] != "incomplete":
                    g = {**g, **relaxed}
                label, _ = confirm_equity(row["states"], g)
                labels.setdefault(f"without_{key}", {})[day] = ref, label
    return {k: list(observations(days, prices, v)) for k, v in labels.items()}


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
            results = score(series, group, prices, models, date(year, 1, 1), date(year, 12, 31), name, ablate=True)
            for key, rows in results.items():
                pooled.setdefault(key, []).extend(rows)
                fold[key] = summarize(rows)
            if year == 2024 and name in FINAL:
                frozen[name] = models
    # Reuse the exact 2024 models. No refit or feature selection on the held-out period.
    start, end = date(2025, 1, 1), group[-1]["trade_date"]
    test = {}
    for name, models in frozen.items():
        for key, rows in score(series, group, prices, models, start, end, name).items():
            test[key] = summarize(rows)
    summary = {name: summarize(rows) for name, rows in pooled.items()}
    for name, result in summary.items():
        recalls = [fold[name]["macro_recall"] for fold in folds.values()]
        result["mean_annual_macro_recall"] = fmean(recalls) if None not in recalls else None
    return {
        "confusion_order": LABELS,
        "context_version": CONTEXT_VERSION,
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
