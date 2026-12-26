# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Check a discovery workbench against the immutable decision audit without any running services."""

import argparse
import csv
import json
import sys
from itertools import groupby
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "data-pipelines" / "volatility"))
import calm
from evaluation import episode_starts, read_rule
from forward_check import SOURCE, checksum
from risk import TRAIN, load, require, score_metrics, sigmoid


def at_error_limits(truth, scores, limits=(25, 50, 100)):
    """Retrospective ROC points only. Never split tied groups or export an operational cutoff."""
    order = np.argsort(-scores)
    end = np.flatnonzero(np.diff(scores[order]) != 0) + 1
    sizes = np.unique(np.r_[0, end, len(order)])
    hits = np.r_[0, np.cumsum(truth[order])][sizes]
    errors = sizes - hits
    result = {}
    for limit in limits:
        i = np.searchsorted(errors, limit, side="right") - 1
        result[limit] = {"hits": int(hits[i]), "non_hits": int(errors[i])}
    return result


def deltas(rows, expected):
    """Drop whole months/assets, retaining exactly the original scores and the paired candidate set."""
    truth = np.array([r["outcome"] for r in rows], dtype=bool)
    scores = {k: np.array([r[k + "_score"] for r in rows]) for k in calm.LIMITS}
    require(len(rows) == expected["eligible"] and truth.sum() == expected["outcomes"], "Wrong population")
    for key, values in scores.items():
        ap = score_metrics(truth, values)["average_precision"]
        hits = truth[np.argsort(-values, kind="stable")[:100]].sum()
        require(ap == expected[key]["average_precision"] and hits == expected[key]["top_hits"],
                f"Ranking mismatch for {key}")
    result = {"at_error_limits": {k: at_error_limits(truth, s) for k, s in scores.items()}}
    for field, values in (("month", [r["trade_date"][:7] for r in rows]),
                          ("asset", [r["wind_code"] for r in rows])):
        groups = np.array(values)
        gaps = []
        for group in np.unique(groups):
            use = groups != group
            if truth[use].any():
                a, b, c = [score_metrics(truth[use], scores[k][use])["average_precision"]
                           for k in ("onset", "risk", "joint")]
                gaps.append((c - a, c - b))
        result[field] = {"groups": len(gaps)}
        if gaps:
            lower, upper = np.min(gaps, axis=0), np.max(gaps, axis=0)
            result[field].update(joint_minus_onset=[float(lower[0]), float(upper[0])],
                                 joint_minus_risk=[float(lower[1]), float(upper[1])])
    return result


def missed_stages(rows, study):
    """Count each missed segment once per stage even when many days qualify."""
    test = sorted((r for r in rows if r["split"] == "test"), key=lambda r: (r["wind_code"], r["ordinal"]))
    original = episode_starts(test, "discovery")
    missed = {k for k, first in original.items() if first is None}
    require(len(original) == study["episodes"] and len(missed) == study["episodes"] - study["covered"],
            "Wrong reference segments")

    def count(field):
        found = episode_starts(({**r, "reached": r.get(field, False)} for r in test), "reached")
        return sum(found[k] is not None for k in missed)

    counts = {"missed": len(missed), **{k: count(k) for k in ("low", "quiet", "available")}}
    for key in calm.LIMITS:
        counts[key] = {stage: count(f"{key}_{stage}") for stage in ("above", "cooled", "picked")}
    return counts


def admit(available, seen, gap):
    """Select before joining labels. Record why other candidates did not make each daily list."""
    queues, last_pick = {}, {}
    available.sort(key=lambda r: r["trade_date"])
    for day, group in groupby(available, key=lambda r: r["trade_date"]):
        day_rows = list(group)
        for key, limit in calm.LIMITS.items():
            used = False
            for row in sorted(day_rows, key=lambda r: (-r[key + "_score"], r["wind_code"])):
                if row[key + "_score"] <= limit:
                    break
                row[key + "_above"] = True
                code, i = row["wind_code"], row["ordinal"]
                previous = last_pick.get((key, code), -gap)
                if i - previous < gap and all((code, k) in seen for k in range(previous, i)):
                    continue
                row[key + "_cooled"] = True
                if used:
                    continue
                used = True
                row[key + "_picked"] = True
                last_pick[key, code] = i
                if row["split"] == "test":
                    queues[day, code, key] = row
    return queues


def verify(folder):
    rule, sha = read_rule(folder / "rule")
    research = folder / "research"
    path = research / "summary/research.json"
    require(checksum(path) == path.with_suffix(".sha256").read_text().strip(), "Corrupt study")
    report = json.loads(path.read_bytes())
    require(report["alerts"]["rule_sha256"] == sha
            and checksum(folder / "daily/manifest.json") == report["daily_manifest_sha256"], "Wrong reference")
    for name in ("calm-review.csv", "calm-outcomes.csv", "selection.json"):
        require(checksum(research / name) == report["audit"][name], f"Corrupt {name}")
    config = json.loads((research / "selection.json").read_bytes())["calm_review"]
    calm.validate(config, sha)
    result = report["alerts"]["test"]["calm_review"]
    universe = load(folder / "daily" / SOURCE, through=None)
    market = calm.Market(universe, TRAIN)
    scores = {}
    for s in universe:
        scale = s.scale(TRAIN)
        if scale is None:
            continue
        x, _ = calm.features(s, scale, market)
        scores[s.code] = sigmoid(x @ config["coefficients"])
    # Check admissions by walking the existing audit in date order. Never filter by outcome before selection.
    rows = pq.read_table(folder / "audit/reference.parquet").to_pylist()
    low, quiet, available = [], [], []
    seen = {}
    rule_settings = rule["onset"]
    gap, window = rule_settings["gap"], rule_settings["quiet"]
    for r in rows:
        code, i = r["wind_code"], r["ordinal"]
        require(r["batch_id"] == report["batch_id"], "Wrong reference batch")
        seen[code, i] = r
        if not r["onset_ready"] or r["onset_score"] > rule_settings["threshold"]:
            continue
        r["risk_score"] = r["score"]
        r["joint_score"] = float(scores[code][i])
        r["low"] = True
        if r["split"] == "test" and r["outcome"] is not None:
            low.append(r)
        if any(seen[code, i-j]["shock"] >= rule["profiles"]["balanced"]["gate"] for j in range(window + 1)):
            continue
        r["quiet"] = True
        if r["split"] == "test" and r["outcome"] is not None:
            quiet.append(r)
        start = i
        while i - start < gap - 1 and (code, start - 1) in seen:
            start -= 1
        if not any(seen[code, k]["discovery"] for k in range(start, i + 1)):
            r["available"] = True
            available.append(r)
    queues = admit(available, seen, gap)

    def read(name):
        with (research / name).open(encoding="utf-8-sig", newline="") as f:
            return list(csv.DictReader(f))

    candidates, outcomes = read("calm-review.csv"), read("calm-outcomes.csv")
    require(len(candidates) == len(outcomes) == len(queues), "Wrong queue length")
    for a, b, key in zip(candidates, outcomes, sorted(queues), strict=True):
        require(all((r["trade_date"], r["wind_code"], r["queue"]) == key for r in (a, b)), "Wrong review")
        decision = queues[key]
        require(a["batch_id"] == report["batch_id"] and a["rule_sha256"] == sha
                and a["version"] == calm.VERSION, "Incorrect review provenance")
        for name in calm.LIMITS:
            col = name + "_score"
            require(abs(float(a[col]) - decision[col]) <= 1e-10, f"Incorrect {col}")
        actual = decision["outcome"]
        require(b["outcome"] == ("" if actual is None else str(int(actual))), "Incorrect label")
    stages = missed_stages(rows, report["alerts"]["test"]["onset_study"])
    for key, cost in result["queues"].items():
        require(stages[key]["picked"] == cost["missed_segments_found"], "Incorrect missed coverage")
    return {"reviews": len(queues), "missed_stages": stages,
            "low": deltas(low, result["low"]), "calm": deltas(quiet, result["calm"])}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workbench", type=Path, required=True)
    print(json.dumps(verify(parser.parse_args().workbench), indent=2, allow_nan=False))
