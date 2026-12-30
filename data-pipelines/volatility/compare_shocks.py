# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Offline cross-market experiment. Outputs must stay outside the mounted research summary."""

import argparse
import csv
import json
from pathlib import Path

import cross_shock as shock
import numpy as np
import onset
from evaluation import read_rule
from forward_check import SOURCE, append_boundary, checksum, inputs
from risk import HORIZON, TRAIN, VALID, load, require

VERSION = "cross-shock-v1"
WINDOWS = {"stress": range(2015, 2019), "development": range(2019, 2022), "comparison": range(2022, 2025)}
LABELS = ("next_day", "next_shock", "high", "start", "missed", "anchor", "early")


def write_json(path, obj):
    with path.open("x", encoding="utf8") as stream:
        json.dump(obj, stream, ensure_ascii=False, allow_nan=False, indent=2)


def write_csv(path, fields, rows):
    with path.open("x", encoding="utf-8-sig", newline="") as stream:
        out = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
        out.writeheader()
        out.writerows(rows)


def save(folder, rows, dates, groups):
    folder.mkdir()
    rows.sort(key=lambda r: (r["date"], r["code"]))
    picks = ["pick_" + k for k in shock.METHODS]
    for r in rows:
        for key in picks:
            r.setdefault(key, False)
    write_csv(folder / "candidates.csv", ["date", "code", "group", *shock.METHODS, *picks], rows)
    write_csv(folder / "outcomes.csv", ["date", "code", *LABELS], rows)
    write_csv(folder / "dates.csv", ["date", "active", "shocks", "observed", "sources", "systemic", "burst"],
              dates.values())
    fields = ["source", "target", "scope", "drop_month_min", "drop_month_max"]
    fields += [p + "_" + k for p in ("source_hot", "otherwise")
               for k in ("eligible", "hits", "pending", "rate", "joint_days", "joint_hits")]
    signals = []
    pairs = shock.transitions(rows, dates, set(groups.values()), signals)
    write_csv(folder / "transitions.csv", fields, pairs)
    key = ["date", "source", "target"]
    write_csv(folder / "joint-watch.csv", [*key, "codes"], signals)
    write_csv(folder / "joint-results.csv", [*key, "joint_hit"], signals)
    return shock.summarize(rows, dates)


def historical(daily, groups, rule, root):
    series = load(daily / SOURCE, through=VALID)
    result, annual = {}, {}
    for name, years in WINDOWS.items():
        rows, dates = [], {}
        for year in years:
            end = np.datetime64(f"{year - 1}-12-31")
            first, last = np.datetime64(f"{year}-01-01"), np.datetime64(f"{year}-12-31")
            items, days, _ = shock.replay(series, groups, rule, end, first, last)
            annual[year] = shock.summarize(items, days)
            rows.extend(items)
            dates.update(days)
            print(year, len(items), "candidates", flush=True)
        result[name] = save(root / name, rows, dates, groups)
    write_json(root / "annual.json", annual)
    return result


def read_groups(path):
    groups = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            code, name = row["wind_code"], row["asset_class"].strip()
            require(code and name and "|" not in name and code not in groups, "Invalid asset dictionary")
            groups[code] = name
    return groups


def previous_tail(rows, series, dates, boundary):
    """Revisit only targets extending past the old cutoff, never count them in the new cohort."""
    lookup = {s.code: s for s in series}
    edges = {s.code: s.days.searchsorted(boundary, side="right") for s in series}
    scales = {s.code: s.scale(TRAIN) for s in series}
    for r in rows:
        code, day = r["code"], r["date"]
        s, edge = lookup[code], edges[code]
        i = s.days.searchsorted(np.datetime64(day))
        if not i < edge <= i + HORIZON:
            continue
        high = start = None
        if np.isfinite(s.future[i]):
            high = bool(s.future[i] > scales[code])
            if i and np.isfinite(s.future[i - 1]):
                start = high and bool(s.future[i - 1] <= scales[code])
        pending = i + 1 == edge
        yield {"date": day, "code": code, "group": r["group"], "sources": dates.get(day, {}).get("sources"),
               "next_was_pending": pending, "next_day": r["next_day"] if pending else None,
               "next_shock": r["next_shock"] if pending else None, "high": high, "start": start}


def run(workbench, dictionary, output, next_daily=None, frozen=None):
    require(bool(next_daily) == bool(frozen), "Pass --next-daily and --frozen together")
    require(not output.exists() and not output.resolve().is_relative_to((workbench / "research").resolve()),
            "Choose a new offline output outside research")
    daily = workbench / "daily"
    groups = read_groups(dictionary)
    rule, sha = read_rule(workbench / "rule")
    require("onset" in rule and rule["onset"]["quiet"] == 3 and rule["onset"]["gap"] == HORIZON
            and rule["onset"]["threshold"] == .065 and rule["profiles"]["balanced"]["gate"] == 1.,
            "Expected the discovery profile")
    original = inputs(daily)
    require(set(original["wind_code"].unique().to_pylist()) <= groups.keys(), "Incomplete asset dictionary")
    [batch] = original["batch_id"].unique().to_pylist()
    meta = {"version": VERSION, "reference": batch, "rule_sha256": sha, "groups": groups,
            "daily_sha256": checksum(daily / SOURCE), "training_end": str(TRAIN)}
    summary = {"notifications_enabled": False, "verified_availability": False,
               "reference": batch, "batch": batch, "version": VERSION}
    if next_daily:
        require(checksum(frozen) == frozen.with_suffix(".sha256").read_text().strip(), "Damaged coefficients")
        saved = json.loads(frozen.read_bytes())
        weights = saved.pop("weights")
        require(saved == meta, "Reference data, asset mapping or rule changed")
        require(set(weights) == {"lag", "closed"} and all(
            np.shape(v) == (onset.WIDTH + 8,) and np.isfinite(v).all() for v in weights.values()
        ), "Invalid frozen weights")
        current = inputs(next_daily)
        _, summary["batch"], boundary = append_boundary(original, current)
        summary["after"] = str(boundary)
        output.mkdir(parents=True)
        if len(current) == len(original):
            return {**summary, "status": "no_new_dates"}
        daily = next_daily
        name = "forward"
    else:
        output.mkdir(parents=True)
        summary.update(historical(daily, groups, rule, output))
        train = load(daily / SOURCE, through=TRAIN)
        weights = shock.fit(train, shock.Panel(train, groups, TRAIN), TRAIN)
        path = output / "frozen.json"
        write_json(path, {**meta, "weights": weights})
        path.with_suffix(".sha256").write_text(checksum(path) + "\n", encoding="ascii")
        name, boundary = "retrospective", VALID
    series = load(daily / SOURCE, through=None)
    last = max(s.days[-1] for s in series)
    require(last > boundary, "No evaluation dates")
    first = VALID + np.timedelta64(1, "D")
    rows, dates, _ = shock.replay(series, groups, rule, TRAIN, first, last, after=boundary, weights=weights)
    if next_daily:
        tail = list(previous_tail(rows, series, dates, boundary))
        write_csv(output / "previous-tail.csv",
                  ["date", "code", "group", "sources", "next_was_pending", "next_day", "next_shock", "high", "start"],
                  tail)
        summary["prior_next"] = shock.rate([r for r in tail if r["next_was_pending"]], "next_shock")
        summary["prior_high"] = shock.rate(tail, "high")
        rows = [r for r in rows if r["date"] > str(boundary)]
        dates = {k: v for k, v in dates.items() if k > str(boundary)}
    summary[name] = save(output / name, rows, dates, groups)
    summary["through"] = str(last)
    summary["status"] = "business_dates_only" if any(r["start"] is not None for r in rows) else "awaiting_labels"
    if not next_daily:
        def keep(day):
            return not "2025-03-27" <= day <= "2025-04-11"
        summary["without_april_cluster"] = save(output / "without_april_cluster",
                                               [r for r in rows if keep(r["date"])],
                                               {k: d for k, d in dates.items() if keep(k)}, groups)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("workbench", "asset-dictionary", "output", "next-daily", "frozen"):
        parser.add_argument("--" + arg, type=Path, required=arg not in ("next-daily", "frozen"))
    args = parser.parse_args()
    result = run(args.workbench, args.asset_dictionary, args.output, args.next_daily, args.frozen)
    write_json(args.output / "summary.json", result)
    print(result["status"])
