"""Replay the balanced rule and compare persistent-risk reminders under an identical time split."""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "volatility"))
import calm
import calm_review
import onset_review
from evaluation import coverage_study, read_rule, resample
from persistence import Block, blocks, calibrate, evaluate, reminders
from risk import TRAIN, VALID, load, require


def test_comparison(parts: list[Block], setting, watch, gate):
    rows = []
    history = {}
    for block in parts:
        proposed = reminders(block, *setting) if setting else block.balanced
        # Keep the previous split and unlabelled tail for timing checks, never in scoring denominators.
        for i in np.flatnonzero(block.valid):
            history[block.code, int(i)] = float(block.shock[i]), bool(proposed[i])
        for i in np.flatnonzero(block.eligible):
            rows.append(
                {
                    "trade_date": str(block.days[i]),
                    "wind_code": block.code,
                    "ordinal": int(i),
                    "balanced": bool(block.balanced[i]),
                    "proposed": bool(proposed[i]),
                    "watch": bool(block.likelihood[i] > watch),
                    "watch_entry": bool(block.likelihood[i] > watch >= block.previous[i]),
                    "outcome": bool(block.truth[i]),
                }
            )
    return {
        "legacy": evaluate(parts, legacy=True),
        "balanced": evaluate(parts),
        "proposed": evaluate(parts, setting),
        "month_block_bootstrap": resample(rows, before="balanced", after="proposed"),
        "coverage_study": coverage_study(
            rows, "balanced", "proposed", history=history, gate=gate, gap=setting[1] if setting else None,
        ),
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
    if "onset" in rule:
        selection["calm_review"] = calm.freeze(load(source, through=TRAIN), rule, sha)
    # Persist the selection trace before opening any post-validation rows.
    path.write_text(json.dumps(selection, indent=2, allow_nan=False), encoding="utf8")
    choice = selection.pop("selected")
    setting = (choice["threshold"], choice["gap"]) if choice else None
    if "persistence" in rule:
        require(
            setting == (rule["persistence"]["threshold"], rule["persistence"]["gap"]),
            "Persistent rule does not match the validation-only selection",
        )
    series = load(source, through=None)
    holdout = blocks(
        series,
        rule["coefficients"],
        TRAIN,
        TRAIN + np.timedelta64(1, "D"),
        max(s.days[-1] for s in series),
        profile,
        design_name,
    )
    for block in holdout:
        block.eligible &= block.days > VALID
    test = test_comparison(holdout, setting, rule["watch"], profile["gate"])
    if "onset" in rule:
        test["onset_study"] = onset_review.review(series, rule, holdout)
        require(test["onset_study"]["persistent"] == test["proposed"], "Different reminder baselines")
        test["calm_review"] = calm_review.study(
            series, holdout, rule, sha, selection["calm_review"], output=path.parent
        )
    return {
        "rule_sha256": sha,
        "persistent_enabled": "persistence" in rule,
        "watch": rule["watch"],
        "score_design": design_name,
        "calibration_end": str(VALID),
        "selected": choice,
        "baseline_validation": selection["validation_base"],
        "candidate_count": len(selection["candidates"]),
        "test": test,
    }
