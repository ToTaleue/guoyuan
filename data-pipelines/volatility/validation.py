"""Expanding time splits. Pool only out-of-fold signals, always with date-specific training scales."""

import hashlib
import json
from collections import defaultdict

import numpy as np
import onset_review
from persistence import calibrate
from risk import (
    FEATURES,
    TRAIN,
    VALID,
    VERSION,
    counts,
    logistic,
    require,
    score_metrics,
    signals,
)


def out_of_fold(series, *, l2=10.0, lookback_years=None, design_name="base"):
    require(all(s.days.max() <= VALID for s in series), "Exclude the test period before calibration")
    folds = defaultdict(list)
    for year in range(2019, 2025):
        cutoff = np.datetime64(f"{year - 1}-12-31")
        first, last = np.datetime64(f"{year}-01-01"), np.datetime64(f"{year}-12-31")
        weights = logistic(series, cutoff, l2=l2, lookback_years=lookback_years, design_name=design_name)
        for s in series:
            high = s.scale(cutoff)
            if high is None:
                continue
            _, mask, y, results = signals(s, high, weights, first, last, design_name=design_name)
            for name, (now, before) in results.items():
                folds[name].append(
                    np.column_stack((np.full(mask.sum(), year), y[mask], now[mask], before[mask]))
                )
    return {name: np.vstack(rows) for name, rows in folds.items()}, weights


def evaluate(rows, threshold, preserve=None):
    year, y, now, prior = rows.T
    active = now > threshold
    event = active & (prior <= threshold)
    if preserve is not None:
        event |= preserve
    truth = y.astype(bool)
    return {
        kind: {
            str(split): counts(flags[mask], truth[mask])
            for split, mask in (
                ("pooled", year > 0),
                ("validation", year == 2024),
                *((i, year == i) for i in range(2019, 2024)),
            )
        }
        for kind, flags in (("alerts", event), ("active", active))
    }


def grid(name):
    if name == "legacy":
        return [1.0]
    if name == "pooled" or name.startswith("shock-"):
        return [i / 100 for i in range(5, 71)]
    return [i / 100 for i in range(40, 201, 2)]


def candidates(folds):
    _, _, now, prior = folds["legacy"].T
    crossing = (now > 1) & (prior <= 1)
    for name, values in folds.items():
        for cutoff in grid(name):
            yield {"family": name, "cutoff": cutoff, **evaluate(values, cutoff)}
            if name.startswith("shock-"):
                yield {"family": "union-" + name, "cutoff": cutoff, **evaluate(values, cutoff, crossing)}


# Notification budgets are relative to the historical crossing count, measured out of fold.
# Floors guard against optimizing the combined crisis years alone.
BUDGETS = {"balanced": (3, 0.44, 0.35), "precise": (2, 0.50, 0.40), "sensitive": (5, 0.35, 0.28)}


def select(records):
    base = records[0]["alerts"]["pooled"]
    choices = {}
    for name, (budget, floor, recent) in BUDGETS.items():
        options = []
        for row in records:
            score = row["alerts"]["pooled"]
            last = row["alerts"]["validation"]
            if (
                row["family"].startswith("union-shock-")
                and score["signals"] <= budget * base["signals"]
                and (score["precision"] or 0) >= floor
                and (last["precision"] or 0) >= recent
                and last["signals"] >= 20
                and score["hits"] > base["hits"]
            ):
                options.append(row)
        require(options, f"No validated {name} candidate. Check the training universe.")
        choices[name] = max(
            options,
            key=lambda r: (r["alerts"]["pooled"]["f1"], r["alerts"]["pooled"]["precision"], r["cutoff"]),
        )
    watch = [
        r for r in records if r["family"] == "pooled" and (r["active"]["pooled"]["precision"] or 0) >= 0.4
    ]
    require(watch, "No validated watch threshold")
    choices["watch"] = max(watch, key=lambda r: r["active"]["pooled"]["f1"])
    return choices


def freeze(series, directory, *, design_name="base", persistent=False, discovery=False):
    require(not discovery or design_name == "excess-v1", "Discovery requires --design excess-v1")
    folds, weights = out_of_fold(series, design_name=design_name)
    results = list(candidates(folds))
    choices = select(results)
    config = {
        "version": VERSION,
        "features": list(FEATURES),
        "train_end": str(TRAIN),
        "validation_end": str(VALID),
        "coefficients": weights,
        "watch": choices["watch"]["cutoff"],
        "profiles": {
            name: {"gate": float(choices[name]["family"].split("-")[-1]), "cutoff": choices[name]["cutoff"]}
            for name in BUDGETS
        },
    }
    if design_name != "base":
        config["design"] = design_name
    if persistent or discovery:
        trace = calibrate(series, config["profiles"]["balanced"], design_name)
        chosen = trace["selected"]
        require(chosen, "No validated persistent reminder setting")
        config["persistence"] = {key: chosen[key] for key in ("threshold", "gap")}
    if discovery:
        config["onset"], onset_trace = onset_review.calibrate(series, config)
    data = json.dumps(config, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()
    sha = hashlib.sha256(data).hexdigest()
    directory.mkdir(parents=True, exist_ok=False)
    (directory / "rule.json").write_bytes(data)
    (directory / "rule.sha256").write_text(sha + "\n", encoding="ascii")
    (directory / "candidates.json").write_text(json.dumps(results, indent=2), encoding="utf8")
    year, truth, score, _ = folds["pooled"].T
    recent = year == 2024
    selection = {
        "sha256": sha, "design": design_name, "baseline": results[0], **choices,
        "scores": {
            "pooled": score_metrics(truth, score),
            "validation": score_metrics(truth[recent], score[recent]),
        },
    }
    if persistent or discovery:
        selection["persistence"] = trace
    if discovery:
        selection["onset"] = onset_trace
    (directory / "validation.json").write_text(json.dumps(selection, indent=2), encoding="utf8")
    return selection
