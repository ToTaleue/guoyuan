"""Offline-only alert optimization. Keep the live balanced rule and add sparse persistent-risk reminders."""

import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "volatility"))
from evaluation import read_rule, resample
from risk import TRAIN, VALID, counts, load, logistic, require, signals


@dataclass
class Block:
    code: str
    days: np.ndarray
    valid: np.ndarray
    eligible: np.ndarray
    truth: np.ndarray
    balanced: np.ndarray
    legacy: np.ndarray
    likelihood: np.ndarray
    previous: np.ndarray


def blocks(series, coefficients, cutoff, first, last, profile, design_name="base"):
    results = []
    for s in series:
        scale = s.scale(cutoff)
        if scale is None:
            continue
        active, eligible, truth, predictions = signals(
            s, scale, coefficients, first, last, design_name=design_name
        )
        now, yesterday = predictions["legacy"]
        base = (now > 1) & (yesterday <= 1)
        peak, before = predictions[f"shock-{profile['gate']}"]
        balanced = base | ((peak > profile["cutoff"]) & (before <= profile["cutoff"]))
        score, prior = predictions["pooled"]
        period = (s.days >= first) & (s.days <= last)
        if period.any():
            results.append(
                Block(
                    s.code,
                    s.days[period],
                    active[period],
                    eligible[period],
                    truth[period],
                    balanced[period] & active[period],
                    base[period] & active[period],
                    score[period],
                    prior[period],
                )
            )
    return results


def reminders(block, threshold, gap):
    """Only yesterday and today can trigger. Future labels are never consulted."""
    result = block.balanced.copy()
    extra = block.valid & (block.likelihood >= threshold) & (block.previous >= threshold)
    last = -gap
    for i in np.flatnonzero(result | extra):
        if result[i] or i - last >= gap:
            result[i] = True
            last = i
    return result


def evaluate(parts, setting=None, legacy=False):
    markers = [(reminders(b, *setting) if setting else b.legacy if legacy else b.balanced) for b in parts]
    predicted = np.concatenate([m[b.eligible] for b, m in zip(parts, markers, strict=True)])
    y = np.concatenate([b.truth[b.eligible] for b in parts])
    return counts(predicted, y)


def calibrate(series, profile, design_name="base"):
    require(all(s.days.max() <= VALID for s in series), "Never calibrate with the final period")
    pooled = []
    for year in range(2019, 2025):
        until = np.datetime64(f"{year - 1}-12-31")
        annual = blocks(
            series,
            logistic(series, until, design_name=design_name),
            until,
            np.datetime64(f"{year}-01-01"),
            np.datetime64(f"{year}-12-31"),
            profile,
            design_name,
        )
        pooled.extend(annual)
    base, recent = evaluate(pooled), evaluate(annual)
    candidates = []
    # Preserve all balanced notifications. Bound the increase in volume and loss of precision.
    for hundredths in range(20, 81, 5):
        for gap in (3, 5, 10):
            setting = (hundredths / 100, gap)
            score, validation = evaluate(pooled, setting), evaluate(annual, setting)
            allowed = (
                score["signals"] <= 1.5 * base["signals"]
                and score["precision"] >= max(0.44, base["precision"] - 0.025)
                and validation["precision"] >= max(0.35, recent["precision"] - 0.03)
                and score["f1"] > base["f1"]
                and validation["f1"] >= recent["f1"]
            )
            candidates.append(
                {
                    "threshold": setting[0],
                    "gap": setting[1],
                    "accepted": bool(allowed),
                    "pooled": score,
                    "validation": validation,
                }
            )
    admissible = [c for c in candidates if c["accepted"]]
    best = max(
        admissible, key=lambda c: (c["pooled"]["f1"], c["pooled"]["precision"], c["gap"]), default=None
    )
    return {"base": base, "validation_base": recent, "selected": best, "candidates": candidates}


def test_comparison(parts, setting):
    rows = []
    for block in parts:
        proposed = reminders(block, *setting) if setting else block.balanced
        for i in np.flatnonzero(block.eligible):
            rows.append(
                {
                    "trade_date": str(block.days[i]),
                    "baseline": bool(block.balanced[i]),
                    "balanced": bool(proposed[i]),
                    "outcome": bool(block.truth[i]),
                }
            )
    return {
        "legacy": evaluate(parts, legacy=True),
        "balanced": evaluate(parts),
        "proposed": evaluate(parts, setting),
        "month_block_bootstrap": resample(rows),
        "first": min(r["trade_date"] for r in rows),
        "last_eligible": max(r["trade_date"] for r in rows),
    }


def research(daily, rules, path):
    import json

    rule, sha = read_rule(rules)
    source = daily / "dws_asset_daily.parquet"
    profile = rule["profiles"]["balanced"]
    design_name = rule.get("design", "base")
    selection = calibrate(load(source, through=VALID), profile, design_name)
    # Persist the selection trace before opening any post-validation rows.
    path.write_text(json.dumps(selection, indent=2, allow_nan=False), encoding="utf8")
    choice = selection.pop("selected")
    setting = (choice["threshold"], choice["gap"]) if choice else None
    series = load(source, through=None)
    holdout = blocks(
        series,
        rule["coefficients"],
        TRAIN,
        VALID + np.timedelta64(1, "D"),
        max(s.days[-1] for s in series),
        profile,
        design_name,
    )
    return {
        "rule_sha256": sha,
        "score_design": design_name,
        "calibration_end": str(VALID),
        "selected": choice,
        "baseline_validation": selection["validation_base"],
        "candidate_count": len(selection["candidates"]),
        "test": test_comparison(holdout, setting),
    }
