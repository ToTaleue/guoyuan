# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5","pyarrow==26.0.1","tzdata==2026.6"]
# ///
"""Reproduce the rejected notification policies and compare the review queues through 2024 only."""

import argparse
import csv
import json
from collections import defaultdict
from dataclasses import replace
from functools import partial
from pathlib import Path

import calm
import calm_review
import numpy as np
import onset
import onset_review
from evaluation import read_rule
from numpy.lib.stride_tricks import sliding_window_view
from risk import HORIZON, TRAIN, VALID, load, require

# (design, joint threshold, retain onset above, require original risk above, minimum onset for a swap)
POLICIES = {
    "dual": ("market", .120, .070, .20, 0.),
    "peer": ("peer", .115, 1., 1., 0.),
    "broad": ("market", .115, 1., 1., 0.),
    "band": ("market", .115, .075, 0., .050),
    "peer_band": ("peer", .115, .080, 0., .040),
    "narrow": ("market", .115, .070, 0., .055),
    "prudent": ("market", .115, .080, 0., .050),
}
WINDOWS = {"stress": range(2015, 2019), "development": range(2019, 2022), "confirmation": range(2022, 2025)}


def peer_features(s, scale, market, *, groups):
    """Offline challenger only. Add prior same-class information, calm interactions and tail history."""
    x = np.where(s.ok[:, None], s.normalized(scale), 0.)
    local = onset.features(x, np.vstack((np.zeros((1, x.shape[1])), x[:-1])))
    broad, n = market.context(s)
    peer, _ = market.context(s, groups)
    change = x[:, 4]
    small = sliding_window_view(np.pad(change, (3, 0)), 4).max(axis=1) < 1.
    interactions = small[:, None] * np.column_stack((broad[:, :5], peer[:, :5]))
    recent, long = [calm.trailing(change, length) for length in (60, 250)]
    history = (
        np.log1p(recent), np.log1p(long), np.log1p(recent / (long + .125)),
        np.log1p(x[:, 5] / (recent + .125)), np.log1p(x[:, 6] / (long + .125)),
        np.log1p(sliding_window_view(np.pad(change, (59, 0)), 60).max(axis=1)),
        calm.trailing(change >= 1, 60), calm.trailing(change >= 1, 250),
    )
    return np.column_stack((local, broad, peer, interactions, *history)), n


def alternate(items, level, keep, confirm, minimum):
    # Preserve all original crossings, shocks, reminders, quiet periods and cooldowns.
    for item in items:
        t = item.track
        swap = (item.score > level) & (t.score > minimum)
        retain = (t.score > keep) & (t.block.likelihood > confirm)
        yield replace(t, score=(swap | retain).astype(float))


def evaluate(parts, rule, threshold):
    trace = []
    r = onset_review.summarize(parts, rule, threshold, trace=trace)
    covered = {(row["wind_code"], row["start"]) for row in trace if row["discovery"]}
    fields = ("combined", "extra", "episodes", "covered", "added", "first_day", "fresh_before", "calm_before")
    return {key: r[key] for key in fields}, covered


def checks(ref, current, review, peer):
    def improves(group):
        before = group["onset"]["average_precision"]
        after = group["joint"]["average_precision"]
        return before is not None and after is not None and after > before

    rankings = peer if current["design"] == "peer" else review
    return {
        "false_positives": current["combined"]["false_positives"] <= ref["combined"]["false_positives"],
        "hits": current["combined"]["hits"] > ref["combined"]["hits"],
        **{key: current[key] >= ref[key] for key in ("covered", "fresh_before", "calm_before")},
        **{key + "_ap": improves(rankings[key]) for key in ("low", "calm")},
    }


def compare_window(annual, years, rule):
    pools = defaultdict(list)
    for year in years:
        for key, values in annual[year].items():
            pools[key].extend(values)
    ref, covered = evaluate(pools["discovery"], rule, rule["onset"]["threshold"])
    after = np.datetime64(f"{years[0] - 1}-12-31")
    review = calm_review.summarize(pools["market"], rule, after)
    peer = {label: calm_review.ranking(pools["peer"], group) for label, group in (("low", "low"), ("calm", "quiet"))}
    variants = {}
    for name, (design, *limits) in POLICIES.items():
        candidates = list(alternate((q.item for q in pools[design]), *limits))
        metrics, found = evaluate(candidates, rule, .5)
        metrics.update(design=design, gained=len(found - covered), lost=len(covered - found))
        metrics["checks"] = checks(ref, metrics, review, peer)
        variants[name] = metrics
    return {"discovery": ref, "alternatives": variants, "review": review, "peer_ranking": peer}


def compare(universe, rule, groups):
    require(all(s.days[-1] <= VALID for s in universe), "Exclude post-validation rows")
    require("onset" in rule and rule["onset"]["threshold"] == .065
            and rule["onset"]["quiet"] == onset.QUIET and rule["onset"]["gap"] == HORIZON
            and rule["profiles"]["balanced"]["gate"] == 1., "Expected the reviewed discovery settings")
    require(all(groups.get(s.code) for s in universe), "Missing asset class")
    annual = {}
    for year in range(2015, 2025):
        cutoff = np.datetime64(f"{year-1}-12-31")
        parts, original = onset_review.fold(universe, year, rule)
        if cutoff == TRAIN:
            require(np.allclose(original, rule["onset"]["coefficients"], atol=1e-10, rtol=0),
                    "Frozen rule and training inputs differ")
        annual[year] = {"discovery": parts}
        for key, design in (("market", calm.features), ("peer", partial(peer_features, groups=groups))):
            weights = calm.fit(universe, cutoff, original, design=design)
            items = calm.rank(universe, parts, cutoff, weights, design=design)
            annual[year][key] = calm_review.replay(items, rule)
    windows = {name: compare_window(annual, years, rule) for name, years in WINDOWS.items()}
    passing = [name for name in POLICIES if all(
        all(window["alternatives"][name]["checks"].values()) for window in windows.values()
    )]
    return {
        "through": str(VALID), "windows": windows, "passing": passing,
        "annual": {str(year): compare_window(annual, [year], rule) for year in annual},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--daily-dir", type=Path, required=True)
    parser.add_argument("--rule-dir", type=Path, required=True)
    parser.add_argument("--asset-dictionary", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    require(not args.output.exists(), "Choose a new comparison file")
    rule, sha = read_rule(args.rule_dir)
    groups = {}
    with args.asset_dictionary.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            code = row["wind_code"]
            require(code not in groups, "Duplicate asset")
            groups[code] = row["asset_class"].strip()
    results = compare(load(args.daily_dir / "dws_asset_daily.parquet", through=VALID), rule, groups)
    with args.output.open("x", encoding="utf8") as f:
        json.dump({"rule_sha256": sha, **results}, f, allow_nan=False, indent=2)
    print("Passing notification policies", results["passing"])


if __name__ == "__main__":
    main()
