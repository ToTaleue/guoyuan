"""Independent onset score. Scoring and admission use current and earlier observations only."""

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from risk import HORIZON, START, design, fit_logistic, require, sigmoid

VERSION = "episode-onset-v1"
WIDTH = 59
QUIET = 3
GAP = HORIZON
# Denominator floors are in units of this asset's training volatility P95.
RATIOS = ((1, 0), (2, 0), (3, 0), (4, 0), (5, 6), (3, 1), (4, 5))


def validate(setting):
    require(isinstance(setting, dict) and setting.get("version") == VERSION, "Unknown onset design")
    weights = setting.get("coefficients")
    require(
        isinstance(weights, list) and len(weights) == WIDTH
        and all(type(v) in (float, int) and np.isfinite(v) for v in weights),
        "Invalid onset coefficients",
    )
    require(
        type(setting.get("threshold")) in (float, int) and 0 < setting["threshold"] < 1
        and type(setting.get("quiet")) is int and 1 <= setting["quiet"] <= 20
        and type(setting.get("gap")) is int and HORIZON <= setting["gap"] <= 60,
        "Invalid onset limits",
    )


def features(now, previous):
    """The two vectors already sent by Flink. Keep this order in sync with OnsetModel."""
    base = design(now, "excess-v1")
    levels = base[:, 1:10]
    delta = levels - np.log1p(np.minimum(previous[:, :9], 10))
    log = np.log(now[:, :7] + 0.125)
    contrast = np.column_stack([log[:, a] - log[:, b] for a, b in RATIOS])
    return np.column_stack(
        (base, delta, np.abs(delta), contrast, np.abs(contrast), levels * now[:, 9:10])
    )


def training_rows(series, end, high):
    # A new segment requires two complete adjacent labels. Do not learn artificial starts at gaps.
    valid = series.eligible(START, end)
    i = np.flatnonzero(valid[1:] & valid[:-1]) + 1
    positive = series.future > high
    return i, positive[i] & ~positive[i - 1]


def matrix(series, high, i, context=None):
    x = series.normalized(high)
    values = features(x[i], x[i - 1])
    if context is not None:  # Offline ablation only. The live schema requires exactly WIDTH terms.
        values = np.column_stack((values, context(series.days[i])))
    return values


def fit(universe, end, context=None):
    xs, ys = [], []
    for series in universe:
        high = series.scale(end)
        if high is None:
            continue
        i, target = training_rows(series, end, high)
        xs.append(matrix(series, high, i, context))
        ys.append(target)
    require(ys and sum(map(len, ys)) >= 200, "Insufficient onset history")
    x, y = np.vstack(xs), np.concatenate(ys).astype(float)
    require(np.isfinite(x).all(), "Invalid onset input")
    return fit_logistic(x, y, 10.0)


def scores(series, high, weights, context=None):
    result = np.full(len(series.days), np.nan)
    i = np.flatnonzero(series.ok[1:] & series.ok[:-1]) + 1
    result[i] = sigmoid(matrix(series, high, i, context) @ weights)
    return result


def preceding(clear, length):
    """Exactly length observed predecessors, excluding today. Invalid rows break a run."""
    return sliding_window_view(np.pad(clear, (length, 0)), length)[:-1].all(axis=1)


def ready(valid, baseline, quiet):
    clear = valid & ~baseline
    return clear & preceding(clear, quiet)


def admitted(allowed, score, threshold, gap, valid):
    """Independent cooldown. A discovery can never delay a crossing, shock or reminder."""
    result = allowed & (score > threshold)
    last = -gap
    for i in np.flatnonzero(result):
        if i - last < gap and valid[last:i].all():
            result[i] = False
        else:
            last = i
    return result
