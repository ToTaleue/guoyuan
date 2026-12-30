"""Offline priority for quiet, low-onset candidates. No alert policy or event IDs are changed."""

from dataclasses import dataclass

import numpy as np
import onset
from onset_review import Track
from risk import TRAIN, fit_logistic, require, sigmoid

VERSION = "calm-review-v1"
MAX_AGE = 5
WIDTH = onset.WIDTH + 11 + 4
LIMITS = {"onset": 0.040, "risk": 0.135, "joint": 0.0675}


def market_values(x):
    """Nine signals normalized by the contributing asset's own training scale."""
    v20, _, v5, rms, change, mad, _, down, down5, _ = x.T
    return np.column_stack((
        np.log1p(change), np.log1p(down), np.log1p(v5), np.log1p(v20),
        change >= 1, change >= 2, np.log1p(rms), np.log1p(mad), np.log1p(down5),
    ))


class Market:
    """An as-of panel shared by all targets. Never use another series' same-day close."""

    def __init__(self, universe, end):
        self.days = np.unique(np.concatenate([s.days for s in universe]))
        self.codes = [s.code for s in universe]
        require(len(set(self.codes)) == len(self.codes) and len({s.batch for s in universe}) == 1,
                "Expected one series per asset in a single batch")
        self.valid = np.zeros((len(self.days), len(universe)), dtype=bool)
        self.values = np.zeros((*self.valid.shape, 9))
        for j, s in enumerate(universe):
            scale = s.scale(end)
            if scale is None:
                continue
            # A missing latest observation invalidates this source. Never skip back across a gap.
            i = np.searchsorted(s.days, self.days, side="left") - 1
            use = (i >= 0) & s.ok[i] & (self.days - s.days[i] <= np.timedelta64(MAX_AGE, "D"))
            self.valid[use, j] = True
            self.values[use, j] = market_values(s.normalized(scale)[i[use]])

    def context(self, s, group=None):
        index = np.searchsorted(self.days, s.days)
        include = self.valid[index]
        include[:, self.codes.index(s.code)] = False
        if group is not None:
            include &= np.array([group[code] == group[s.code] for code in self.codes])
        n = include.sum(axis=1)
        values = self.values[index]
        means = np.einsum("ij,ijk->ik", include, values) / np.maximum(n, 1)[:, None]
        peak = (values[:, :, 0] * include).max(axis=1)
        return np.column_stack((means, peak, n == 0)), n


def trailing(x, length):
    """Fixed-denominator rolling mean. Incomplete input windows contribute zero."""
    total = np.concatenate(([0.0], np.cumsum(x, dtype=float)))
    return (total[1:] - total[np.maximum(np.arange(1, len(x) + 1) - length, 0)]) / length


def features(s, scale, market):
    x = np.where(s.ok[:, None], s.normalized(scale), 0.)
    local = onset.features(x, np.vstack((np.zeros((1, x.shape[1])), x[:-1])))
    context, n = market.context(s)
    history = [np.log1p(trailing(x[:, j], length)) for j in (0, 2) for length in (60, 250)]
    return np.column_stack((local, context, *history)), n


def combine(x, starts, outcomes, original):
    """A ranking logit, not a probability calibration or an alert threshold."""
    require(np.isfinite(x).all() and len(x) >= 200, "Invalid review training set")
    first = np.asarray(fit_logistic(x, starts.astype(float), 10.))
    days = np.asarray(fit_logistic(x, outcomes.astype(float), 10.))
    joint = 0.375 * (first + days)
    joint[:onset.WIDTH] += 0.25 * np.asarray(original)
    return np.round(joint, 12).tolist()


def fit(universe, end, original, *, design=features):
    require(end <= TRAIN, "Review training must end no later than 2023")
    market = Market(universe, end)
    matrices, starts, outcomes = [], [], []
    for s in universe:
        scale = s.scale(end)
        if scale is None:
            continue
        i, first = onset.training_rows(s, end, scale)
        values, _ = design(s, scale, market)
        matrices.append(values[i])
        starts.append(first)
        outcomes.append(s.future[i] > scale)
    require(bool(matrices), "Missing review history")
    return combine(np.vstack(matrices), np.concatenate(starts), np.concatenate(outcomes), original)


def freeze(universe, rule, sha):
    require(all(s.days[-1] <= TRAIN for s in universe), "Exclude post-training rows from review fit")
    original = rule["onset"]["coefficients"]
    require(np.allclose(onset.fit(universe, TRAIN), original, rtol=0, atol=1e-10),
            "Discovery coefficients differ from the review training snapshot")
    return {
        "version": VERSION, "rule_sha256": sha, "train_end": str(TRAIN),
        "limits": LIMITS.copy(), "coefficients": fit(universe, TRAIN, original),
    }


def validate(config, sha):
    require(config["version"] == VERSION and config["rule_sha256"] == sha
            and config["train_end"] == str(TRAIN) and config["limits"] == LIMITS,
            "Unexpected review version, rule or limits")
    weights = config["coefficients"]
    require(isinstance(weights, list) and len(weights) == WIDTH
            and all(type(v) in (int, float) and np.isfinite(v) for v in weights),
            "Invalid review coefficients")


@dataclass
class Ranked:
    track: Track
    score: np.ndarray
    sources: np.ndarray

    def scores(self):
        return {"onset": self.track.score, "risk": self.track.block.likelihood, "joint": self.score}


def rank(universe, tracks, end, weights, *, design=features):
    market = Market(universe, end)
    by_code = {s.code: s for s in universe}
    for t in tracks:
        s = by_code[t.block.code]
        matrix, n = design(s, s.scale(end), market)
        i = np.searchsorted(s.days, t.block.days)
        scores = sigmoid(matrix[i] @ weights)
        require(np.isfinite(scores[t.allowed]).all(), "Missing review rank")
        yield Ranked(t, scores, n[i])
