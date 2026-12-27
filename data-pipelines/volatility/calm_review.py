"""Replay a bounded, non-notifying research queue. Future labels enter only in summarize()."""

import csv
from collections import Counter
from dataclasses import dataclass, replace
from typing import NamedTuple

import calm
import numpy as np
import onset
import onset_review
from risk import TRAIN, VALID, counts, require, score_metrics


@dataclass
class Queue:
    item: calm.Ranked
    notices: np.ndarray
    low: np.ndarray
    quiet: np.ndarray
    ready: np.ndarray
    picks: dict[str, np.ndarray]


class Admission(NamedTuple):
    notices: np.ndarray
    low: np.ndarray
    quiet: np.ndarray
    ready: np.ndarray


def admission(t, rule):
    """Shared offline candidate masks, independent of ranking and future outcomes."""
    setting = rule["onset"]
    b = t.block
    notices = t.baseline | onset_review.extra(t, setting["threshold"], setting["gap"])
    low = t.allowed & (t.score <= setting["threshold"])
    small = b.valid & (b.shock < rule["profiles"]["balanced"]["gate"])
    quiet = low & small & onset.preceding(small, setting["quiet"])
    # Alert clocks remain independent. Do not spend a review slot after a recent real notification.
    i = np.arange(len(notices))
    last = np.maximum.accumulate(np.where(notices, i, -setting["gap"]))
    reset = np.maximum.accumulate(np.where(~b.valid, i, -1))
    ready = quiet & ((i - last >= setting["gap"]) | (last < reset))
    return Admission(notices, low, quiet, ready)


def prepare(item, rule):
    return Queue(item, *admission(item.track, rule), {})


def select(queues, key, threshold, gap):
    """At most one per closed business date, with an independent per-asset cooldown."""
    options = []
    for j, q in enumerate(queues):
        b = q.item.track.block
        score = q.item.scores()[key]
        q.picks[key] = np.zeros_like(b.valid)
        for i in np.flatnonzero(q.ready & (score > threshold)):
            options.append((b.days[i], -score[i], b.code, j, i))
    last = {}
    used = None
    for day, _, _, j, i in sorted(options):
        q = queues[j]
        prev = last.get(j, -gap)
        if day == used or (i - prev < gap and q.item.track.block.valid[prev:i].all()):
            continue
        q.picks[key][i] = True
        last[j] = i
        used = day


def replay(items, rule):
    # One call per uninterrupted replay, including any warm-up prefix.
    queues = [prepare(r, rule) for r in items]
    require(len(queues) and len({q.item.track.block.code for q in queues}) == len(queues),
            "Expected one review track per asset")
    for key, threshold in calm.LIMITS.items():
        select(queues, key, threshold, rule["onset"]["gap"])
    return queues


def ranking(queues, group):
    eligible = [getattr(q, group) & q.item.track.block.eligible for q in queues]
    truth = np.concatenate([q.item.track.block.truth[m] for q, m in zip(queues, eligible, strict=True)])
    result = {"eligible": len(truth), "outcomes": int(truth.sum()), "top_size": min(100, len(truth))}
    for key in calm.LIMITS:
        scores = np.concatenate([q.item.scores()[key][m] for q, m in zip(queues, eligible, strict=True)])
        top = np.argsort(-scores, kind="stable")[:100]
        result[key] = {
            "average_precision": score_metrics(truth, scores)["average_precision"],
            "top_hits": int(truth[top].sum()),
        }
    return result


def review_cost(queues, key, rule, after, outcomes=None):
    episodes = Counter()
    picks, labels = [], []
    pending = 0
    months, assets = Counter(), Counter()
    for q in queues:
        t, flags = q.item.track, q.picks[key]
        b = t.block
        require(not (q.notices & flags).any(), "Review overlapping a notification")
        pending += int((flags & (b.days > after) & ~b.eligible).sum())
        picks.append(flags[b.eligible])
        labels.append(b.truth[b.eligible])
        wrong = flags & b.eligible & ~b.truth
        months.update(map(str, b.days[wrong].astype("datetime64[M]")))
        if wrong.any():
            assets[b.code] += int(wrong.sum())
        # Compare against all discovery notifications. A review is not an alert.
        trace = [] if outcomes is not None else None
        episodes.update(onset_review.episode_counts(
            replace(t, baseline=q.notices), flags, rule, rule["onset"]["threshold"],
            control=False, trace=trace,
        ))
        if outcomes is not None:
            found = {e["discovery"]: e for e in trace if e["new_coverage"]}
            for i in np.flatnonzero(flags & (b.days > after)):
                day = str(b.days[i])
                e = found.get(day, {})
                fresh = bool(e.get("known_start") and e["clear_prior"] and e["lead"])
                outcomes.append((day, b.code, key, int(b.truth[i]) if b.eligible[i] else None,
                                 e.get("start"), e.get("shock"), e.get("lead"),
                                 int(fresh), int(fresh and e["calm_start"])))
    metrics = counts(np.concatenate(picks), np.concatenate(labels))
    return {
        "threshold": calm.LIMITS[key], "reviewed": metrics["signals"], "hits": metrics["hits"],
        "non_hits": metrics["false_positives"], "pending": pending,
        "missed_segments_found": episodes["added"], "fresh_before": episodes["fresh_before"],
        "calm_before": episodes["calm_before"], "never_watched": episodes["never_watched"],
        "peak_month_non_hits": max(months.values(), default=0),
        "peak_asset_non_hits": max(assets.values(), default=0),
    }


def summarize(queues, rule, after=VALID, *, outcomes=None):
    require(all((q.item.track.block.days[q.item.track.block.eligible] > after).all() for q in queues),
            "Review scoring includes warm-up dates")
    return {
        "version": calm.VERSION, "notifications_enabled": False, "verified_availability": False,
        "daily_limit": 1, "gap": rule["onset"]["gap"], "quiet": rule["onset"]["quiet"],
        "low": ranking(queues, "low"), "calm": ranking(queues, "quiet"),
        "queues": {key: review_cost(queues, key, rule, after, outcomes) for key in calm.LIMITS},
    }


def export(queues, folder, batch, sha, after, outcomes):
    """Keep decisions and later outcomes in separate local files, outside the aggregate API."""
    rows = []
    for q in queues:
        t = q.item.track
        b = t.block
        for key, flags in q.picks.items():
            for i in np.flatnonzero(flags & (b.days > after)):
                rows.append((str(b.days[i]), b.code, key, batch, sha, calm.VERSION, int(q.item.sources[i]),
                             float(t.score[i]), float(b.likelihood[i]), float(q.item.score[i])))
    with (folder / "calm-review.csv").open("x", encoding="utf-8-sig", newline="") as f:
        out = csv.writer(f)
        out.writerow(("trade_date", "wind_code", "queue", "batch_id", "rule_sha256", "version",
                      "prior_assets", "onset_score", "risk_score", "joint_score"))
        out.writerows(sorted(rows))
    with (folder / "calm-outcomes.csv").open("x", encoding="utf-8-sig", newline="") as f:
        out = csv.writer(f)
        out.writerow(("trade_date", "wind_code", "queue", "outcome", "found_segment", "shock", "lead",
                      "fresh_before", "calm_before"))
        out.writerows(sorted(outcomes))


def study(series, parts, rule, sha, config, *, after=VALID, output=None):
    calm.validate(config, sha)
    tracks = onset_review.tracks(series, parts, TRAIN, rule, rule["onset"]["coefficients"])
    queues = replay(calm.rank(series, tracks, TRAIN, config["coefficients"]), rule)
    outcomes = [] if output is not None else None
    report = summarize(queues, rule, after, outcomes=outcomes)
    if output is not None:
        export(queues, output, series[0].batch, sha, after, outcomes)
    return report
