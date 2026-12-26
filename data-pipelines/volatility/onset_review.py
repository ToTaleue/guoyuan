"""Purged yearly folds for the optional discovery profile, with a separate notification budget."""

from collections import Counter
from dataclasses import dataclass

import numpy as np
import onset
from persistence import Block, blocks, reminders
from risk import HORIZON, TRAIN, VALID, counts, logistic, require


@dataclass
class Track:
    block: Block
    baseline: np.ndarray
    allowed: np.ndarray
    score: np.ndarray


def tracks(universe, parts, cutoff, rule, weights, context=None):
    by_code = {s.code: s for s in universe}
    setting = rule["persistence"]
    quiet = rule.get("onset", {}).get("quiet", onset.QUIET)
    for b in parts:
        s = by_code[b.code]
        primary = reminders(b, setting["threshold"], setting["gap"])
        score = onset.scores(s, s.scale(cutoff), weights, context)
        yield Track(b, primary, onset.ready(b.valid, primary, quiet), score[np.searchsorted(s.days, b.days)])


def fold(universe, year, rule, context=None):
    end = np.datetime64(f"{year - 1}-12-31")
    first, last = np.datetime64(f"{year}-01-01"), np.datetime64(f"{year}-12-31")
    original = logistic(universe, end, design_name=rule["design"])
    weights = onset.fit(universe, end, context)
    parts = blocks(universe, original, end, first, last, rule["profiles"]["balanced"], rule["design"])
    return list(tracks(universe, parts, end, rule, weights, context)), weights


def extra(t, threshold, gap, control=False):
    score = t.block.likelihood if control else t.score
    return onset.admitted(t.allowed, score, threshold, gap, t.block.valid)


def volume(parts, threshold, gap, control):
    return sum(int(extra(t, threshold, gap, control)[t.block.eligible].sum()) for t in parts)


def cutoff(parts, limit, grid, *, control=False, gap=onset.GAP):
    # With the same cooldown, earliest eligible admissions maximize the count of non-overlapping windows.
    low, high = 0, len(grid) - 1
    while low < high:
        mid = (low + high) // 2
        if volume(parts, grid[mid], gap, control) > limit:
            low = mid + 1
        else:
            high = mid
    return float(grid[low])


def missed_reason(scores, allowed, threshold):
    """Assign each missed episode to the furthest stage it reached."""
    if not np.isfinite(scores).any():
        return "unavailable"
    above = scores > threshold
    if not above.any():
        return "below_threshold"
    return "cooldown" if (above & allowed).any() else "quiet"


def episode_counts(t, addition, rule, threshold, *, control, trace):
    """Use labels only after both streams of decisions are complete."""
    b = t.block
    y = b.eligible & b.truth
    alert = t.baseline | addition
    score = b.likelihood if control else t.score
    quiet = rule.get("onset", {}).get("quiet", onset.QUIET)
    gate = rule["profiles"]["balanced"]["gate"]
    clear = onset.preceding(b.valid & ~alert, quiet)
    prior_clear = onset.preceding(b.valid & ~t.baseline, quiet)
    calm = onset.preceding(b.valid & (b.shock < gate), quiet)
    starts = np.flatnonzero(y & ~np.r_[False, y[:-1]])
    ends = np.flatnonzero(y & ~np.r_[y[1:], False]) + 1
    result = Counter(episodes=len(starts))
    for start, end in zip(starts, ends, strict=True):
        before = np.flatnonzero(t.baseline[start:end])
        after = np.flatnonzero(alert[start:end])
        hits = np.flatnonzero(b.shock[start + 1 : start + HORIZON + 1] >= gate)
        anchor = int(hits[0] + 1) if hits.size else None
        first = int(after[0]) if after.size else None
        previous = int(before[0]) if before.size else None
        early = anchor is not None and first is not None and first < anchor
        earlier_base = anchor is not None and previous is not None and previous < anchor
        pristine = bool(calm[start] and b.shock[start] < gate)
        # The first scored row may continue an episode from the reference snapshot.
        known_start = bool(start > 0 and b.valid[start - 1] and not b.truth[start - 1])
        clear_start = known_start and bool(clear[start])
        why = None
        if first is None:
            why = missed_reason(score[start:end], t.allowed[start:end], threshold)
            result[why] += 1
        result["first_day_base"] += int(previous == 0)
        result["first_day"] += int(first == 0)
        result["fresh_base"] += int(earlier_base and known_start and prior_clear[start])
        result["fresh_combined"] += int(early and clear_start)
        if trace is not None:
            trace.append({
                "wind_code": b.code, "start": str(b.days[start]), "last": str(b.days[end - 1]),
                "persistent": str(b.days[start + previous]) if previous is not None else None,
                "discovery": str(b.days[start + first]) if first is not None else None,
                "shock": str(b.days[start + anchor]) if anchor is not None else None,
                "new_coverage": previous is None and first is not None,
                "clear_prior": bool(clear[start]), "known_start": known_start, "calm_start": pristine,
                "missed_reason": why,
                "lead": anchor - first if early else None,
            })
        if not after.size:
            continue
        result["covered"] += 1
        if before.size:
            result["earlier"] += int(after[0] < before[0])
            continue
        result["added"] += 1
        result["never_watched"] += int(not (b.likelihood[start:end] > rule["watch"]).any())
        result["below_at_alert"] += int(b.likelihood[start + after[0]] <= rule["watch"])
        if anchor is None:
            result["no_shock"] += 1
        elif first == anchor:
            result["same_day"] += 1
        elif first > anchor:
            result["late"] += 1
        else:
            result["before"] += 1
            if clear_start:
                result["fresh_before"] += 1
                result["lead_periods"] += anchor - first
                result["calm_before"] += int(pristine)
    return result


def summarize(parts, rule, threshold, *, control=False, trace=None):
    base, added, truth = [], [], []
    episodes = Counter()
    gap = rule.get("onset", {}).get("gap", onset.GAP)
    for t in parts:
        b = t.block
        flags = extra(t, threshold, gap, control)
        base.append(t.baseline[b.eligible])
        added.append(flags[b.eligible])
        truth.append(b.truth[b.eligible])
        episodes.update(episode_counts(t, flags, rule, threshold, control=control, trace=trace))
    a, x, y = map(np.concatenate, (base, added, truth))
    require(not (a & x).any(), "Overlapping risk alerts")
    missed = {k: episodes[k] for k in ("unavailable", "below_threshold", "quiet", "cooldown")}
    require(sum(missed.values()) + episodes["covered"] == episodes["episodes"], "Incomplete missed-episode audit")
    fields = ("episodes", "covered", "added", "earlier", "never_watched", "below_at_alert",
              "before", "same_day", "late", "no_shock", "fresh_before", "lead_periods", "calm_before",
              "first_day_base", "first_day", "fresh_base", "fresh_combined")
    return {
        "threshold": threshold, "missed": missed,
        "persistent": counts(a, y), "combined": counts(a | x, y), "extra": counts(x, y),
        **{k: episodes[k] for k in fields},
    }


def matched_control(parts, rule, target):
    """Retrospective workload comparison, not an operational threshold. Never consult outcomes."""
    values = np.unique(np.concatenate([t.block.likelihood[t.allowed] for t in parts] + [np.array([0., 1.])]))
    gap = rule.get("onset", {}).get("gap", onset.GAP)
    limit = cutoff(parts, target, values, control=True, gap=gap)
    return summarize(parts, rule, limit, control=True)


def checks(result, yearly, matched):
    a, b = result["persistent"], result["combined"]
    return {
        "volume": b["signals"] <= 1.5 * a["signals"],
        "precision": (b["precision"] or 0) >= 0.40,
        "increment": (result["extra"]["precision"] or 0) >= 0.22,
        "recall": (b["recall"] or 0) > (a["recall"] or 0),
        "f1": (b["f1"] or 0) > (a["f1"] or 0),
        "added_every_year": all(r["added"] for r in yearly.values()),
        "fresh_years": sum(r["fresh_before"] > 0 for r in yearly.values()) >= 2,
        "never_watched": result["never_watched"] > 0,
        "matched_volume": result["extra"]["signals"] == matched["extra"]["signals"],
        "matched_gain": result["fresh_before"] > matched["fresh_before"],
    }


def calibrate(universe, rule):
    require(all(s.days.max() <= VALID for s in universe), "Exclude the test period from onset calibration")
    require(rule.get("design") == "excess-v1" and "persistence" in rule, "Need enhanced reminders")
    development = []
    for year in range(2019, 2022):
        development.extend(fold(universe, year, rule)[0])
    budget = sum(int(t.baseline[t.block.eligible].sum()) for t in development)
    require(budget > 0, "No development alerts")
    choices = []
    for percent in (45, 35, 25):
        threshold = cutoff(development, budget * percent // 100, np.arange(1, 201) / 200)
        choices.append((percent, threshold))
    confirmation = {}
    for year in range(2022, 2025):
        confirmation[str(year)], weights = fold(universe, year, rule)
    pooled = [t for annual in confirmation.values() for t in annual]
    candidates = []
    for percent, threshold in choices:
        yearly = {y: summarize(p, rule, threshold) for y, p in confirmation.items()}
        result = summarize(pooled, rule, threshold)
        matched = matched_control(pooled, rule, result["extra"]["signals"])
        gates = checks(result, yearly, matched)
        candidates.append({
            "development_budget_pct": percent, "development": summarize(development, rule, threshold),
            "confirmation": result, "by_year": yearly, "matched_control": matched, "checks": gates,
        })
        if all(gates.values()):
            # The 2024 fold already uses weights fitted only through TRAIN (2023-12-31).
            setting = {
                "version": onset.VERSION, "threshold": threshold, "quiet": onset.QUIET,
                "gap": onset.GAP, "coefficients": weights,
            }
            onset.validate(setting)
            return setting, {"selected": percent, "candidates": candidates}
    raise ValueError("No onset threshold met the independent review criteria. Keep persistent mode.")


def review(universe, rule, parts=None, *, trace=None):
    """Hold the calibration fixed. Parts include the prior year but score only the test period."""
    config = rule["onset"]
    if parts is None:
        parts = blocks(
            universe, rule["coefficients"], TRAIN, TRAIN + np.timedelta64(1, "D"),
            max(s.days[-1] for s in universe), rule["profiles"]["balanced"], rule["design"],
        )
        for b in parts:
            b.eligible &= b.days > VALID
    current = list(tracks(universe, parts, TRAIN, rule, config["coefficients"]))
    result = summarize(current, rule, config["threshold"], trace=trace)
    result["matched_control"] = matched_control(current, rule, result["extra"]["signals"])
    result["quiet"], result["gap"] = config["quiet"], config["gap"]
    return result
