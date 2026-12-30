# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Compare frozen rules or fit an offline challenger. Never replace deployed artifacts."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from evaluation import decisions, read_rule, resample, summarize
from risk import VALID, load, require, score_metrics
from validation import BUDGETS, evaluate, out_of_fold

BASE = (None, 10.0)
CONFIGS = [(window, l2) for window in (None, 5) for l2 in (1.0, 10.0, 100.0)]


def measure(series, profile, window, l2, *, design_name="base"):
    folds, weights = out_of_fold(series, l2=l2, lookback_years=window, design_name=design_name)
    legacy = folds["legacy"]
    gate = folds[f"shock-{float(profile['gate'])}"]
    crossing = (legacy[:, 2] > 1.0) & (legacy[:, 3] <= 1.0)
    scores = evaluate(gate, profile["cutoff"], crossing)["alerts"]
    pooled, recent = scores["pooled"], scores["validation"]
    budget, floor, last_floor = BUDGETS["balanced"]
    valid = (
        pooled["signals"] <= budget * int(crossing.sum())
        and (pooled["precision"] or 0) >= floor
        and (recent["precision"] or 0) >= last_floor
        and recent["signals"] >= 20
        and pooled["hits"] > int(np.sum(crossing & legacy[:, 1].astype(bool)))
    )
    return {
        "lookback_years": window,
        "l2": l2,
        "eligible": valid,
        "pooled": pooled,
        "validation_2024": recent,
        "coefficients": weights,
    }


def select_candidate(series, rule):
    require(all(s.days.max() <= VALID for s in series), "Exclude test data before selection")
    rows = [
        measure(series, rule["profiles"]["balanced"], *config, design_name=rule.get("design", "base"))
        for config in CONFIGS
    ]
    baseline = rows[CONFIGS.index(BASE)]
    require(np.allclose(baseline["coefficients"], rule["coefficients"], atol=1e-8, rtol=0),
            "Frozen weights do not match the reference training history")
    alternatives = [row for row in rows if row is not baseline and row["eligible"]]
    require(alternatives, "No alternative cleared the same alert budget and precision floors")
    # Choose just one challenger before any test rows are loaded. Tie order is fixed by CONFIGS.
    chosen = max(alternatives, key=lambda r: (r["pooled"]["f1"], r["pooled"]["precision"]))
    return rows, chosen


def paired_test(reference, alternative):
    pairs = []
    for a, b in zip(reference, alternative, strict=True):
        for field in ("batch_id", "wind_code", "measure", "trade_date", "model_version", "outcome", "split"):
            require(a[field] == b[field], f"Unpaired test row: {field}")
        if a["split"] == "test":
            pairs.append({**b, "baseline": a["balanced"]})
    require(any(row["outcome"] is not None for row in pairs), "No held-out observations")
    results = summarize(pairs)
    return {
        "first": min(row["trade_date"] for row in pairs),
        "last": max(row["trade_date"] for row in pairs),
        "current": results["baseline"],
        "alternative": results["balanced"],
        "paired_months": resample(pairs),
    }


def rule_sha(rule):
    return hashlib.sha256(json.dumps(
        rule, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()).hexdigest()


def run(daily, rule_dir, output, challenger_dir=None):
    require(not output.exists(), "Choose a new report file")
    source = daily / "dws_asset_daily.parquet"
    rule, sha = read_rule(rule_dir)
    if challenger_dir is None:
        development = load(source, through=VALID)
        candidates, chosen = select_candidate(development, rule)
        alternative = {**rule, "coefficients": chosen["coefficients"]}
        alt_sha = rule_sha(alternative)
    else:
        alternative, alt_sha = read_rule(challenger_dir)
        chosen = {"design": alternative.get("design", "base"), "profile": alternative["profiles"]["balanced"]}
    models = json.loads((daily / "models.json").read_bytes())
    full = load(source, through=None)
    if challenger_dir is None:
        require(full[0].batch == development[0].batch, "Source batch changed during evaluation")

    def rows(settings, version):
        for asset in full:
            yield from decisions(asset, models[asset.code], settings, version, "balanced")

    current = list(rows(rule, sha))
    challenger = list(rows(alternative, alt_sha))
    comparison = paired_test(current, challenger)
    report = {
        "batch_id": full[0].batch,
        "base_rule_sha256": sha,
        "candidate_sha256": alt_sha,
        "profile": rule["profiles"]["balanced"],
        "selected": chosen,
        "test": comparison,
    }
    if challenger_dir is None:
        report["validation"] = candidates
    else:
        # Cross the two policies and two sets of coefficients on exactly the
        # same rows, without fitting or selecting anything on this period.
        for name, model, policy in (
            ("model_only", alternative, rule),
            ("thresholds_only", rule, alternative),
        ):
            control = {**model, "profiles": policy["profiles"], "watch": policy["watch"]}
            comparison[name] = paired_test(current, rows(control, rule_sha(control)))["alternative"]
        for name, data in (("current", current), ("alternative", challenger)):
            valid = [r for r in data if r["split"] == "test" and r["outcome"] is not None]
            comparison[name + "_scores"] = score_metrics(
                [r["outcome"] for r in valid], [r["score"] for r in valid]
            )
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--daily-dir", type=Path, required=True)
    parser.add_argument("--rule-dir", type=Path, required=True)
    parser.add_argument("--challenger-dir", type=Path, help="Compare a second frozen rule without retraining")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = run(args.daily_dir, args.rule_dir, args.output, args.challenger_dir)
    print(json.dumps({"selected": result["selected"], "test": result["test"]}, indent=2))
