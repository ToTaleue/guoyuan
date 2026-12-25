"""Calibrate persistent high-volatility reminders with expanding, purged time folds."""

from dataclasses import dataclass

import numpy as np
from risk import VALID, counts, logistic, require, signals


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
    shock: np.ndarray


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
                    s.raw[period, 4] / scale,
                )
            )
    return results


def persistent_flags(valid, primary, score, prior, threshold, gap):
    """Preserve every primary alert. Count gaps in observations, never in calendar days."""
    result = valid & primary
    extra = (score >= threshold) & (prior >= threshold)
    reset = ~np.isfinite(prior)
    last = -gap
    for i in np.flatnonzero(valid & (result | extra | reset)):
        if reset[i]:
            last = -gap
        if result[i] or (extra[i] and i - last >= gap):
            result[i] = True
            last = i
    return result


def reminders(block, threshold, gap):
    return persistent_flags(
        block.valid, block.balanced, block.likelihood, block.previous, threshold, gap
    )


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
