# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Reconcile a cross-shock replay with discovery decisions and the missed-episode audit."""

import argparse
import csv
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "data-pipelines" / "volatility"))
from evaluation import digest, read_rule
from forward_check import SOURCE, checksum
from risk import require


def read(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def verify(workbench, run, cases, output):
    rule, sha = read_rule(workbench / "rule")
    frozen = json.loads((run / "frozen.json").read_bytes())
    require(checksum(run / "frozen.json") == (run / "frozen.sha256").read_text().strip()
            and frozen["rule_sha256"] == sha and frozen["daily_sha256"] == checksum(workbench / "daily" / SOURCE),
            "Wrong reference")
    data = run / "retrospective"
    history = pq.read_table(workbench / "audit/reference.parquet").to_pylist()
    index, by_day = {}, defaultdict(list)
    expected = {}
    for row in history:
        code, n = row["wind_code"], row["ordinal"]
        require(row["batch_id"] == frozen["reference"] and row["rule_version"] == digest(sha, "discovery"),
                "Wrong decision audit")
        index[code, n] = row
        by_day[row["trade_date"]].append(row)
        if row["split"] != "test" or not row["onset_ready"] or row["onset_score"] > rule["onset"]["threshold"]:
            continue
        if any(index[code, n - j]["shock"] >= 1 for j in range(4)):
            continue
        if not any(index.get((code, n - j), {}).get("discovery") for j in range(5)):
            expected[row["trade_date"], code] = row

    dates = {r["date"]: r for r in read(data / "dates.csv")}
    bursts, prior = set(), []
    for day, records in sorted(by_day.items()):
        if len(records) < 20:
            continue
        groups = frozen["groups"]
        active = Counter(groups[r["wind_code"]] for r in records)
        hits = Counter(groups[r["wind_code"]] for r in records if r["shock"] >= 1)
        sources = sorted(g for g, n in hits.items() if n >= 2 and n / active[g] >= .25)
        systemic = sum(hits.values()) / len(records) >= .25 and len(sources) >= 3
        first = systemic and len(prior) >= 5 and not any(prior[-5:])
        prior.append(systemic)
        if records[0]["split"] != "test":
            continue
        saved = dates.pop(day)
        require(saved["sources"] == "|".join(sources) and saved["burst"] == str(first)
                and saved["systemic"] == str(systemic) and int(saved["shocks"]) == sum(hits.values()),
                "Wrong shock summary")
        if first:
            bursts.add(day)
    require(not dates, "Unexpected broad date")

    opportunities = defaultdict(list)
    picks = read(data / "candidates.csv")
    labels = read(data / "outcomes.csv")
    require(len(picks) == len(labels) == len(expected), "Wrong cohort size")
    for a, b in zip(picks, labels, strict=True):
        day, code = a["date"], a["code"]
        r = expected.pop((day, code))
        nxt = index.get((code, r["ordinal"] + 1))
        require((b["date"], b["code"]) == (day, code) and b["next_day"] == (nxt["trade_date"] if nxt else "")
                and b["next_shock"] == (str(nxt["shock"] >= 1) if nxt else ""), "Wrong next observation")
        require(b["high"] == ("" if r["outcome"] is None else str(r["outcome"])), "Wrong label")
        prev = index[code, r["ordinal"] - 1]
        if prev["outcome"] is not None and r["outcome"] is not None:
            require(b["start"] == str(r["outcome"] and not prev["outcome"]), "Wrong onset")
        if b["early"] == "True":
            require(day < b["anchor"] and r["outcome"], "Not before the shock")
            opportunities[code, b["missed"]].append(day)

    result = []
    for e in read(cases):
        if not int(e["candidates_before"]):
            continue
        days = sorted(opportunities.pop((e["wind_code"], e["start"])))
        require(len(days) == int(e["candidates_before"]) and days[-1] < e["shock"], "Wrong case dates")
        result.append({k: e[k] for k in ("wind_code", "start", "last", "shock")} | {
            "first_candidate": days[0], "last_candidate": days[-1],
            "burst_days": "|".join(d for d in days if d in bursts),
        })
    require(not opportunities and not expected, "Unmatched cases")
    with output.open("x", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=["wind_code", "start", "last", "shock", "first_candidate",
                                              "last_candidate", "burst_days"])
        writer.writeheader()
        writer.writerows(result)
    print(len(picks), "candidates,", len(result), "eligible missed segments,",
          sum(bool(r["burst_days"]) for r in result), "overlap a burst before the shock")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("workbench", "run", "cases", "output"):
        parser.add_argument("--" + key, type=Path, required=True)
    args = parser.parse_args()
    verify(args.workbench, args.run, args.cases, args.output)
