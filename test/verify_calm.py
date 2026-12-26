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
from evaluation import digest, episode_starts, read_rule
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


def stage(rows, key):
    """The furthest stage reached on any observation, counting a segment only once."""
    gates = (("low", "outside_low"), ("quiet", "not_quiet"), ("available", "recent_alert"),
             (key + "_above", "below_limit"), (key + "_cooled", "cooldown"), (key + "_picked", "daily_limit"))
    return next((why for field, why in gates if not any(r.get(field) for r in rows)), "picked")


def missed_stages(seen, episodes, study, window):
    """Join completed decisions to the episode audit only after all three lists have been replayed."""
    test = [r for _, r in sorted(seen.items()) if r["split"] == "test"]
    original = episode_starts(test, "discovery")
    trace = {(e["wind_code"], e["start"]): e for e in episodes}
    require(len(trace) == len(episodes) == len(original) == study["episodes"], "Wrong reference segments")
    groups, cases = [], []
    for (code, start), first in original.items():
        if first is not None:
            continue
        e = trace[code, seen[code, start]["trade_date"]]
        group = []
        while (r := seen.get((code, start + len(group)))) and r["outcome"]:
            group.append(r)
        require(e["discovery"] is None and group[-1]["trade_date"] == e["last"], "Wrong missed interval")
        groups.append(group)
        clean = bool(e["known_start"] and e["clear_prior"] and e["calm_start"] and e["shock"])
        before = [r for r in group if clean and r["trade_date"] < e["shock"]]
        eligible = [r for r in before if r.get("available")]
        peak = max(eligible, key=lambda r: r["score"], default={})
        case = {k: e[k] for k in ("wind_code", "start", "last", "shock", "missed_reason")}
        case.update(clean_start=clean, candidates_before=len(eligible),
                    peak_risk_day=peak.get("trade_date"), peak_risk=peak.get("score"))
        for key in calm.LIMITS:
            case[key + "_stage"] = stage(group, key)
            case[key + "_day"] = next((r["trade_date"] for r in group if r.get(key + "_picked")), None)
            # A review immediately before the segment invalidates strict early credit even after cooldown.
            prior = any(seen.get((code, i), {}).get(key + "_picked") for i in range(start - window, start))
            case[key + "_before"] = ("not_applicable" if not clean else
                                     "prior_review" if prior else stage(before, key))
        cases.append(case)

    def count(field):
        return sum(any(r.get(field) for r in group) for group in groups)

    require(len(cases) == study["episodes"] - study["covered"], "Wrong missed count")
    counts = {"missed": len(cases), **{k: count(k) for k in ("low", "quiet", "available")}}
    counts["clean_starts"] = sum(c["clean_start"] for c in cases)
    counts["candidates_before"] = sum(c["candidates_before"] > 0 for c in cases)
    for key in calm.LIMITS:
        counts[key] = {step: count(f"{key}_{step}") for step in ("above", "cooled", "picked")}
        counts[key]["calm_before"] = sum(c[key + "_before"] == "picked" for c in cases)
    return counts, sorted(cases, key=lambda c: (c["start"], c["wind_code"]))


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


def verify(folder, missed_csv=None):
    rule, sha = read_rule(folder / "rule")
    research = folder / "research"
    path = research / "summary/research.json"
    require(checksum(path) == path.with_suffix(".sha256").read_text().strip(), "Corrupt study")
    report = json.loads(path.read_bytes())
    manifest = folder / "daily/manifest.json"
    require(report["alerts"]["rule_sha256"] == sha and checksum(manifest) == report["daily_manifest_sha256"]
            and checksum(folder / "daily" / SOURCE) == json.loads(manifest.read_bytes())["files"][SOURCE]["sha256"],
            "Wrong reference")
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
    version = digest(sha, "discovery")
    for r in rows:
        code, i = r["wind_code"], r["ordinal"]
        require(r["batch_id"] == report["batch_id"] and r["rule_version"] == version
                and (code, i) not in seen, "Wrong reference batch, profile or duplicate row")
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
    episodes = pq.read_table(folder / "audit/onset_episodes.parquet").to_pylist()
    stages, cases = missed_stages(seen, episodes, report["alerts"]["test"]["onset_study"], window)
    for key, cost in result["queues"].items():
        require(stages[key]["picked"] == cost["missed_segments_found"]
                and stages[key]["calm_before"] == cost["calm_before"], "Incorrect missed coverage")
        expected = {(r["wind_code"], r["found_segment"]): (r["trade_date"], r["calm_before"])
                    for r in outcomes if r["queue"] == key and r["found_segment"]}
        found = {(c["wind_code"], c["start"]): (c[key + "_day"], "1" if c[key + "_before"] == "picked" else "0")
                 for c in cases if c[key + "_day"]}
        require(found == expected, "Wrong first review day or early credit")
    checks = {"reviews": len(queues), "missed_stages": stages,
              "low": deltas(low, result["low"]), "calm": deltas(quiet, result["calm"])}
    if missed_csv is not None:
        fields = ["wind_code", "start", "last", "shock", "missed_reason", "clean_start",
                  "candidates_before", "peak_risk_day", "peak_risk"]
        fields += [f"{key}_{part}" for key in calm.LIMITS for part in ("stage", "day", "before")]
        with missed_csv.open("x", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=fields)
            writer.writeheader()
            writer.writerows(cases)
    return checks


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workbench", type=Path, required=True)
    parser.add_argument("--missed-csv", type=Path, help="New file for post-hoc episode diagnostics only")
    args = parser.parse_args()
    print(json.dumps(verify(args.workbench, args.missed_csv), indent=2, allow_nan=False))
