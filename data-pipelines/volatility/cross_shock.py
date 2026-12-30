"""Offline, non-notifying tests of shock breadth and episode onset. Dates are business dates only."""

from collections import Counter, defaultdict
from dataclasses import replace

import calm_review
import numpy as np
import onset
import onset_review
from persistence import blocks
from risk import HORIZON, TRAIN, fit_logistic, require, score_metrics, sigmoid

METHODS = ("onset", "risk", "lag", "closed")
MAX_AGE = 5
CAPACITY = 3
MIN_ASSETS = 20


def bursts(active, systemic):
    """After five broad sessions without another shock. Sparse dates never advance the clock."""
    result = np.zeros(len(active), dtype=bool)
    i = np.flatnonzero(active)
    result[i] = systemic[i] & onset.preceding(~systemic[i], HORIZON)
    return result


class Panel:
    def __init__(self, series, groups, end):
        self.days = np.unique(np.concatenate([s.days for s in series]))
        self.codes = [s.code for s in series]
        require(len(set(self.codes)) == len(series) and len({s.batch for s in series}) == 1,
                "Expected one batch and one series per asset")
        self.group = np.array([groups[code] for code in self.codes])
        z = np.full((len(self.days), len(series)), np.nan)
        for j, s in enumerate(series):
            high = s.scale(end)
            if high is not None:
                z[np.searchsorted(self.days, s.days[s.ok]), j] = s.raw[s.ok, 4] / high
        self.valid = np.isfinite(z)
        self.z = np.nan_to_num(z)
        hits = self.z >= 1.
        self.n = self.valid.sum(axis=1)
        self.hits = hits.sum(axis=1)
        self.hot, self.observed = {}, {}
        for name in sorted(set(self.group)):
            mask = self.group == name
            n = self.valid[:, mask].sum(axis=1)
            k = hits[:, mask].sum(axis=1)
            self.observed[name] = n >= 2
            self.hot[name] = (k >= 2) & (4 * k >= n)
        self.active = self.n >= MIN_ASSETS
        self.systemic = self.active & (4 * self.hits >= self.n) & (sum(self.hot.values()) >= 3)
        self.first = bursts(self.active, self.systemic)

    def context(self, code, days, lag):
        """Two disjoint groups. Neither the target nor its same-day availability enters lagged inputs."""
        j = self.codes.index(code)
        others = np.arange(len(self.codes)) != j
        same = self.group == self.group[j]
        sources = self.valid[:, others].sum(axis=1) >= MIN_ASSETS - 1
        if lag:
            # Last broad date strictly before t. Never backfill one missing series from another day.
            possible = np.flatnonzero(sources)
            if not len(possible):
                return np.tile([0., 0., 0., 1.], (len(days), 2))
            k = np.searchsorted(self.days[possible], days) - 1
            i = possible[np.maximum(k, 0)]
            use = (k >= 0) & (days - self.days[i] <= np.timedelta64(MAX_AGE, "D"))
        else:
            i = np.searchsorted(self.days, days)
            use = sources[i]
        columns = []
        for include in (others & same, ~same):
            n = self.valid[:, include].sum(axis=1)[i] * use
            z = self.z[:, include][i] * use[:, None]
            for values in (z >= 1., z >= 2., np.log1p(z)):
                columns.append(values.sum(axis=1) / np.maximum(n, 1))
            columns.append(n == 0)
        return np.column_stack(columns)

    def snapshots(self, first, last):
        return {str(self.days[i]): {
            "date": str(self.days[i]), "active": int(self.n[i]), "shocks": int(self.hits[i]),
            "observed": "|".join(g for g in self.observed if self.observed[g][i]),
            "sources": "|".join(g for g in self.hot if self.hot[g][i]),
            "systemic": bool(self.systemic[i]), "burst": bool(self.first[i]),
        } for i in np.flatnonzero(self.active & (self.days >= first) & (self.days <= last))}


def fit(series, panel, end):
    """Original adjacent-label target and regularization. Never optimize on the missed cases."""
    require(end <= TRAIN, "Training after the frozen cutoff")
    designs, labels = {"lag": [], "closed": []}, []
    for s in series:
        scale = s.scale(end)
        if scale is None:
            continue
        i, target = onset.training_rows(s, end, scale)
        base = onset.matrix(s, scale, i)
        labels.append(target)
        for key, values in designs.items():
            context = panel.context(s.code, s.days[i], key == "lag")
            values.append(np.column_stack((base, context)))
    y = np.concatenate(labels).astype(float)
    return {k: fit_logistic(np.vstack(rows), y, 10.) for k, rows in designs.items()}


def candidates(series, panel, tracks, end, rule, weights):
    """Decision data only, before evaluating any future movements."""
    lookup = {s.code: s for s in series}
    for t in tracks:
        b = t.block
        s = lookup[b.code]
        i = np.flatnonzero(calm_review.admission(t, rule).ready)
        idx = np.searchsorted(s.days, b.days[i])
        base = onset.matrix(s, s.scale(end), idx)
        scores = {"onset": t.score[i], "risk": b.likelihood[i]}
        for key, beta in weights.items():
            ctx = panel.context(b.code, b.days[i], key == "lag")
            scores[key] = sigmoid(np.column_stack((base, ctx)) @ beta)
        for pos, index in enumerate(i):
            yield {
                "date": str(b.days[index]), "code": b.code, "group": panel.group[panel.codes.index(b.code)],
                **{k: float(v[pos]) for k, v in scores.items()},
            }


def select(rows, dates):
    by_day = defaultdict(list)
    for r in rows:
        by_day[r["date"]].append(r)
    for day, items in by_day.items():
        if dates.get(day, {}).get("burst"):
            for method in METHODS:
                for r in sorted(items, key=lambda x: (-x[method], x["code"]))[:CAPACITY]:
                    r["pick_" + method] = True


def outcomes(tracks, rule):
    """Use all official decisions, including warm-up. No same-day or post-shock credit."""
    result = {}
    for t in tracks:
        b = t.block
        setting = rule["onset"]
        official = t.baseline | onset_review.extra(t, setting["threshold"], setting["gap"])
        trace = []
        onset_review.episode_counts(replace(t, baseline=official), np.zeros_like(official), rule,
                                    setting["threshold"], control=False, trace=trace)
        missed = {}
        for e in trace:
            if e["discovery"] is None:
                lo = np.searchsorted(b.days, np.datetime64(e["start"]))
                hi = np.searchsorted(b.days, np.datetime64(e["last"]))
                for i in range(lo, hi + 1):
                    missed[i] = e
        for i in np.flatnonzero(b.valid):
            day = str(b.days[i])
            nxt = i + 1 < len(b.days) and b.valid[i + 1]
            e = missed.get(i)
            result[day, b.code] = {
                "next_day": str(b.days[i + 1]) if nxt else None,
                "next_shock": bool(b.shock[i + 1] >= 1.) if nxt else None,
                "high": bool(b.truth[i]) if b.eligible[i] else None,
                "start": bool(b.truth[i] and not b.truth[i - 1]) if b.eligible[i] and i and b.valid[i - 1] else None,
                "missed": e["start"] if e else None, "anchor": e["shock"] if e else None,
                "early": bool(e and e["known_start"] and e["clear_prior"] and e["calm_start"]
                              and e["shock"] and day < e["shock"]),
            }
    return result


def replay(series, groups, rule, end, first, last, *, after=None, weights=None):
    panel = Panel(series, groups, end)
    if after is None:
        tracks, _ = onset_review.fold(series, int(str(first)[:4]), rule)
    else:
        parts = blocks(series, rule["coefficients"], TRAIN, TRAIN + np.timedelta64(1, "D"), last,
                       rule["profiles"]["balanced"], rule["design"])
        require(len(parts) == len(series), "Incomplete frozen universe")
        for b in parts:
            b.eligible &= b.days > after
        tracks = list(onset_review.tracks(series, parts, TRAIN, rule, rule["onset"]["coefficients"]))
    if weights is None:
        weights = fit(series, panel, end)
    dates = panel.snapshots(first, last)
    rows = [r for r in candidates(series, panel, tracks, end, rule, weights)
            if str(first) <= r["date"] <= str(last)]
    select(rows, dates)
    labels = outcomes(tracks, rule)
    return [{**r, **labels[r["date"], r["code"]]} for r in rows], dates, weights


def rate(rows, field):
    known = [r[field] for r in rows if r[field] is not None]
    return {"hits": sum(known), "eligible": len(known), "pending": len(rows) - len(known),
            "rate": sum(known) / len(known) if known else None}


def ranking(rows, field):
    available = [r for r in rows if r[field] is not None]
    result = rate(rows, field)
    truth = np.array([r[field] for r in available], dtype=bool)
    for key in METHODS:
        scores = np.array([r[key] for r in available])
        order = np.argsort(-scores, kind="stable")
        # Retrospective ROC point. Include whole groups at ties, never expose the implied cutoff.
        ends = np.flatnonzero(np.diff(scores[order]) != 0) + 1
        sizes = np.unique(np.r_[0, ends, len(order)])
        hits = np.r_[0, np.cumsum(truth[order])][sizes]
        j = np.searchsorted(sizes - hits, 100, side="right") - 1
        result[key] = {"ap": score_metrics(truth, scores)["average_precision"],
                       "hits_at_100_errors": int(hits[j]), "errors": int(sizes[j] - hits[j])}
    return result


def watch(rows):
    covered = {(r["code"], r["missed"]) for r in rows if r["missed"]}
    early = {(r["code"], r["missed"]) for r in rows if r["early"]}
    return {"size": len(rows), "missed_found": len(covered), "before_shock": len(early),
            **{field: rate(rows, field) for field in ("next_shock", "high", "start")}}


def summarize(rows, dates):
    broad = [r for r in rows if r["date"] in dates]
    batch = [r for r in broad if dates[r["date"]]["burst"]]
    normal = [r for r in broad if not dates[r["date"]]["systemic"]]
    return {
        "broad_dates": len(dates), "systemic": sum(d["systemic"] for d in dates.values()),
        "bursts": sum(d["burst"] for d in dates.values()),
        "non_systemic": watch(normal), "burst_all": watch(batch),
        "lists": {k: watch([r for r in batch if r.get("pick_" + k)]) for k in METHODS},
        "rankings": {field: ranking(rows, field) for field in ("start", "high", "next_shock")},
    }


def joint_days(rows):
    """One trial per source day with two or more quiet candidates in a target class."""
    by_day = defaultdict(list)
    for row in rows:
        by_day[row["date"]].append(row)
    results = {}
    for day, cohort in by_day.items():
        if len(cohort) < 2 or any(r["next_shock"] is None for r in cohort):
            continue
        hits = Counter(r["next_day"] for r in cohort if r["next_shock"])
        results[day] = max(hits.values(), default=0) >= 2
    return results


def drop_month(hot, other):
    """Range of paired differences after dropping one source month at a time."""
    deltas = []
    for month in sorted({date[:7] for date in hot.keys() | other.keys()}):
        a, b = ([hit for date, hit in g.items() if date[:7] != month] for g in (hot, other))
        if a and b:
            deltas.append(sum(a) / len(a) - sum(b) / len(b))
    return min(deltas, default=None), max(deltas, default=None)


def transitions(rows, dates, names, signals=None):
    """Source-conditional frequencies, not causal estimates. Exclude own class."""
    by_target = defaultdict(list)
    for r in rows:
        if r["date"] in dates:
            by_target[r["group"]].append(r)
    for target, observations in sorted(by_target.items()):
        for source in sorted(names - {target}):
            for scope in ("all", "non_systemic_quiet_target"):
                hot, other = [], []
                for r in observations:
                    day = dates[r["date"]]
                    if source not in day["observed"].split("|"):
                        continue
                    triggered = day["sources"].split("|")
                    if scope != "all" and (day["systemic"] or target in triggered):
                        continue
                    (hot if source in triggered else other).append(r)
                if not hot:
                    continue
                result = {"source": source, "target": target, "scope": scope}
                joint = []
                for prefix, values in (("source_hot", hot), ("otherwise", other)):
                    paired = joint_days(values)
                    joint.append(paired)
                    result[prefix + "_joint_days"] = len(paired)
                    result[prefix + "_joint_hits"] = sum(paired.values())
                    for key, value in rate(values, "next_shock").items():
                        result[prefix + "_" + key] = value
                if signals is not None and scope == "non_systemic_quiet_target":
                    # A single watch per date and directed class pair, including unlabelled dates.
                    codes = defaultdict(list)
                    for row in hot:
                        codes[row["date"]].append(row["code"])
                    for date, members in sorted(codes.items()):
                        if len(members) >= 2:
                            signals.append({"date": date, "source": source, "target": target,
                                            "codes": "|".join(sorted(members)), "joint_hit": joint[0].get(date)})
                result["drop_month_min"], result["drop_month_max"] = drop_month(*joint)
                yield result
