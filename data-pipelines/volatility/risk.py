"""Causal single-series volatility features and purged forward labels, shared by training and audit."""

import itertools
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
from numpy.lib.stride_tricks import sliding_window_view

FEATURES = ("vol20", "vol10", "vol5", "rms3", "abs1", "mad5", "mad20", "down1", "down5", "yield")
# The wire format stays at ten factors. Extra coefficients apply to the first
# seven (unsigned) magnitudes, in their existing order, after the intercept and base terms.
EXCESS = FEATURES[:7]
DESIGNS = {"base": 1 + len(FEATURES), "excess-v1": 1 + len(FEATURES) + len(EXCESS)}
START = np.datetime64("2010-01-01")
TRAIN = np.datetime64("2023-12-31")
VALID = np.datetime64("2024-12-31")
HORIZON = 5
VERSION = "volatility-risk-v1"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def factors(changes, vol, bond):
    """Rows end at t, including the t-1 to t change. The last column is an indicator."""
    windows = sliding_window_view(np.pad(changes, (19, 0), constant_values=np.nan), 20)
    absolute = np.abs(windows)
    return np.column_stack(
        (
            vol,
            windows[:, -10:].std(axis=1, ddof=1),
            windows[:, -5:].std(axis=1, ddof=1),
            np.sqrt(np.mean(windows[:, -3:] ** 2, axis=1)),
            absolute[:, -1],
            absolute[:, -5:].mean(axis=1),
            absolute.mean(axis=1),
            np.maximum(-changes, 0) if not bond else np.zeros(len(vol)),
            np.maximum(-windows[:, -5:].mean(axis=1), 0) if not bond else np.zeros(len(vol)),
            np.full(len(vol), float(bond)),
        )
    )


def forward(changes, ok):
    """At t the label uses t+1..t+5, without crossing a missing observation or a split boundary."""
    result = np.full(len(changes), np.nan)
    if len(changes) > HORIZON:
        valid = sliding_window_view(ok, HORIZON + 1).all(axis=1)
        future = sliding_window_view(changes[1:], HORIZON).std(axis=1, ddof=1)
        result[:-HORIZON] = np.where(valid, future, np.nan)
    return result


@dataclass
class Series:
    code: str
    batch: str
    measure: str
    days: np.ndarray
    ok: np.ndarray
    raw: np.ndarray
    future: np.ndarray

    def scale(self, until):
        mask = (self.days >= START) & (self.days <= until) & self.ok
        if mask.sum() < 60:
            return None
        high = float(np.quantile(self.raw[mask, 0], 0.95))
        return high if high > 0 else None

    def normalized(self, high):
        result = self.raw.copy()
        result[:, :-1] /= high
        return result

    def eligible(self, first, last):
        valid = (self.days >= first) & (self.days <= last) & self.ok & np.isfinite(self.future)
        valid[-HORIZON:] = False
        valid[:-HORIZON] &= self.days[HORIZON:] <= last
        return valid


def load(path: Path, through=VALID):
    """Development does not even read held-out rows. Evaluation explicitly passes through=None."""
    columns = [
        "wind_code",
        "trade_date",
        "batch_id",
        "measure",
        "feature_version",
        "window_status",
        "return_1d",
        "yield_change_1d_bp",
        "volatility_20",
    ]
    filters = None if through is None else [("trade_date", "<=", date.fromisoformat(str(through)))]
    table = pq.read_table(path, columns=columns, filters=filters).sort_by(
        [("wind_code", "ascending"), ("trade_date", "ascending")]
    )
    require(len(table) and len(table["batch_id"].unique()) == 1, "Expected one replay batch")
    require(
        table["feature_version"].unique().to_pylist() == ["guoyuan-daily-v1"], "Incorrect feature version"
    )
    codes = table["wind_code"].to_numpy()
    parts = np.r_[0, np.where(codes[1:] != codes[:-1])[0] + 1, len(table)]
    series = []
    for a, b in itertools.pairwise(parts):
        t = table.slice(int(a), int(b - a))
        code, batch = codes[a], t["batch_id"][0].as_py()
        days = t["trade_date"].to_numpy()
        require(np.all(days[1:] > days[:-1]), f"{code}: duplicate trade date")
        [measure] = t["measure"].unique().to_pylist()
        require(measure in ("close", "yield"), f"Unknown measure {measure}")
        bond = measure == "yield"
        ok = t["window_status"].to_numpy() == "ok"
        change = t["yield_change_1d_bp" if bond else "return_1d"].to_numpy()
        vol = t["volatility_20"].to_numpy()
        raw = factors(change, vol, bond)
        require(np.isfinite(raw[ok]).all() and (raw[ok] >= 0).all(), f"{code}: incomplete window")
        series.append(Series(code, batch, measure, days, ok, raw, forward(change, ok)))
    return series


def design(x, design_name="base"):
    require(design_name in DESIGNS, "Unknown risk design")
    features = np.log1p(np.minimum(x, 10.0))
    features[:, -1] = x[:, -1]
    columns = [np.ones(len(x)), features]
    if design_name == "excess-v1":
        # One unit is the asset's training-only P95 of 20-day volatility.
        # Above it the fitted response can change slope, including in the tail.
        columns.append(np.log1p(np.maximum(x[:, : len(EXCESS)] - 1.0, 0.0)))
    return np.column_stack(columns)


def logistic(series, end, *, l2=10.0, lookback_years=None, design_name="base"):
    """Pooled ridge logistic fit. Never use targets whose fifth observation is after end."""
    require(np.isfinite(l2) and l2 > 0, "Positive finite regularization required")
    start = START
    if lookback_years is not None:
        require(isinstance(lookback_years, int) and 1 <= lookback_years <= 100, "Invalid training period")
        # Keep the same long-run label threshold for every candidate. Restrict only the fit observations.
        first_year = int(str(end)[:4]) - lookback_years + 1
        start = max(START, np.datetime64(f"{first_year}-01-01"))
    xs, ys = [], []
    for s in series:
        high = s.scale(end)
        if high is None:
            continue
        mask = s.eligible(start, end)
        xs.append(design(s.normalized(high)[mask], design_name))
        ys.append(s.future[mask] > high)
    require(ys and sum(len(y) for y in ys) >= 200, "Insufficient history")
    x, y = np.vstack(xs), np.concatenate(ys).astype(float)
    return fit_logistic(x, y, l2)


def fit_logistic(x, y, l2):
    """Ridge logistic regression with a free intercept in column zero."""
    require(0 < y.mean() < 1, "Need positive and negative examples")
    beta = np.zeros(x.shape[1])
    penalty = np.eye(len(beta)) * l2
    penalty[0, 0] = 0.0
    for _ in range(50):
        p = sigmoid(x @ beta)
        h = x.T @ ((p * (1 - p))[:, None] * x) + penalty
        change = np.linalg.solve(h, x.T @ (p - y) + penalty @ beta)
        beta -= change
        if np.linalg.norm(change) < 1.0e-9:
            return np.round(beta, 12).tolist()
    raise ValueError("Logistic optimizer did not converge")


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-np.clip(x, -40, 40)))


def scores(x, weights, *, design_name="base"):
    pooled = sigmoid(design(x, design_name) @ weights)
    result = {
        "legacy": x[:, 0],
        "fast": x[:, 2],
        "blend": (x[:, 0] + x[:, 2] + x[:, 3]) / 3,
        "pooled": pooled,
    }
    # A new shock is a separate signal. Consecutive qualifying shocks generate only one notification.
    for gate in (0.5, 1.0, 1.5, 2.0):
        result[f"shock-{gate}"] = np.where(x[:, 4] >= gate, pooled, 0.0)
    return result


def score_metrics(truth, score):
    """Threshold-free evaluation. Group equal scores before computing average precision."""
    y, p = np.asarray(truth, dtype=bool), np.asarray(score, dtype=float)
    require(y.shape == p.shape and y.ndim == 1 and np.isfinite(p).all(), "Invalid score pairs")
    ap = None
    if y.any():
        order = np.argsort(-p)
        end = np.flatnonzero(np.r_[np.diff(p[order]) != 0, True])
        hits = np.cumsum(y[order])[end]
        ap = float(np.sum(np.diff(np.r_[0, hits]) * hits / (end + 1)) / y.sum())
    return {
        "eligible": len(y),
        "average_precision": ap,
        "brier": float(np.mean((p - y) ** 2)) if len(y) else None,
    }


def signals(s, high, weights, first, last, *, design_name="base"):
    active = s.ok & (s.days >= first) & (s.days <= last)
    estimates = scores(s.normalized(high), weights, design_name=design_name)
    result = {}
    for name, score in estimates.items():
        prior = np.r_[np.nan, np.where(s.ok, score, np.nan)[:-1]]
        result[name] = (score, prior)
    return active, s.eligible(first, last), s.future > high, result


def counts(signal, y):
    n = int(np.sum(signal))
    total = int(y.sum())
    hits = int(np.sum(y & signal))
    return {
        "eligible": len(y),
        "outcomes": total,
        "signals": n,
        "hits": hits,
        "missed": total - hits,
        "false_positives": n - hits,
        "precision": hits / n if n else None,
        "recall": hits / total if total else None,
        "f1": 2 * hits / (n + total) if n + total else None,
    }
