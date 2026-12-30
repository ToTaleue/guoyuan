"""Causal 1d reference for docs/05. A window counts observations, never calendar days."""

import math
from collections import deque

import numpy as np

from . import inputs

VERSION = "guoyuan-daily-v1"
EQUITY_VERSION = "guoyuan-equity-inputs-v1"
CONTEXT_VERSION = "guoyuan-equity-context-v1"
EQUITY_WARMUP = 25  # The first usable DIF needs 26 closes.
TURNOVER = inputs.TURNOVER
EQUITIES = ("000300.SH", "000905.SH", "000852.SH", "399006.SZ")
BONDS = ("S0059744", "S0059747", "S0059749", "S0059752")


def sample_std(values):
    mean = math.fsum(values) / len(values)
    return math.sqrt(math.fsum((v - mean) ** 2 for v in values) / (len(values) - 1))


def daily(series):
    """Yield one feature row even during warm-up or around nonpositive closes."""
    bond = series.measure == "yield"
    window = deque(maxlen=21)
    changes = deque(maxlen=20)
    for row in series.rows:
        change = None
        value = row["value"]
        if window:
            prior = window[-1]["value"]
            if bond:
                change = float(100 * (value - prior))
            elif min(prior, value) > 0:
                change = float(value) / float(prior) - 1
            changes.append(change)
        window.append(row)
        values = [float(obs["value"]) for obs in window]
        now = values[-1]
        count = len(changes) - changes.count(None)
        times = [r.get("available_at") for r in window]
        status = "nonpositive_price" if not bond and min(values) <= 0 else "warmup" if count < 20 else "ok"
        result = {
            "wind_code": series.wind_code,
            "asset_id": series.asset_id,
            "measure": series.measure,
            "unit": series.unit,
            "trade_date": row["trade_date"],
            "value": row["value"],
            "source_file_id": row["source_file_id"],
            "source_line": row["source_line"],
            "batch_id": row["batch_id"],
            "source_available_at": row.get("available_at"),
            "available_at": max(times) if all(times) else None,
            "audit": row.get("audit", ""),
            "feature_version": VERSION,
            "window_status": status,
            "sample_count": count,
            "change_unit": "bp" if bond else "ratio",
            "return_1d": None if bond else change,
            "yield_change_1d_bp": change if bond else None,
            "volatility_20": sample_std(changes) if count == 20 else None,
            "momentum_20": None,
            "drawdown_20": None,
            "reversal_5": None,
            "ma_20": None,
            "trend_20": None,
            "upper_20": None,
            "lower_20": None,
            "breakout": None,
        }
        if len(values) == 21:
            if bond:
                result["momentum_20"] = float(100 * (value - window[0]["value"]))
            else:
                high, low = max(values[:-1]), min(values[:-1])
                result.update(upper_20=high, lower_20=low, breakout=int(now > high) - int(now < low))
                if count == 20:
                    result["momentum_20"] = now / values[0] - 1
        if len(values) >= 20:
            peak = max(values[-20:])
            if bond:
                high = max(obs["value"] for obs in list(window)[-20:])
                result["drawdown_20"] = float(100 * (value - high))
            else:
                result["ma_20"] = math.fsum(values[-20:]) / 20
                if min(values[-20:]) > 0:
                    result.update(trend_20=now / result["ma_20"] - 1, drawdown_20=now / peak - 1)
        if not bond and len(values) >= 6 and min(values[-6:]) > 0:
            result["reversal_5"] = -(now / values[-6] - 1)
        yield result


def curve(series):
    """Each spread requires both legs on the same observation day."""
    quotes = [{r["trade_date"]: r["value"] for r in series.get(code, [])} for code in BONDS]

    def spread(day, long, short):
        if day in quotes[long] and day in quotes[short]:
            return float(100 * (quotes[long][day] - quotes[short][day]))
        return None

    for day in sorted(set().union(*quotes)):
        yield {
            "trade_date": day,
            "spread_10y_1y_bp": spread(day, 2, 0),
            "spread_5y_1y_bp": spread(day, 1, 0),
            "spread_30y_10y_bp": spread(day, 3, 2),
        }


def ema(values, period):
    result = np.full(len(values), np.nan)
    if len(values) >= period:
        result[period - 1] = values[:period].mean()
        for i in range(period, len(values)):
            result[i] = result[i - 1] + (values[i] - result[i - 1]) * (2 / (period + 1))
    return result


def equity_inputs(rows):
    """Rebuild model inputs from the full ordered price history, including all warm-up days."""
    values = np.array([float(r["value"]) for r in rows])
    dif = ema(values, 12) - ema(values, 26)
    gain = loss = 0.0
    changes = deque(maxlen=20)
    for i, row in enumerate(rows):
        if i:
            delta = values[i] - values[i - 1]
            up, down = max(delta, 0), max(-delta, 0)
            if i <= 14:
                gain += up
                loss += down
                if i == 14:
                    gain /= 14
                    loss /= 14
            else:
                gain = (13 * gain + up) / 14
                loss = (13 * loss + down) / 14
            changes.append(row["return_1d"])
        if i >= 14:
            row["rsi_14"] = 100 * (gain / (gain + loss)) if gain + loss else 50.0
        if row["window_status"] != "ok":
            continue
        inputs.check(len(changes) == 20 and None not in changes, "Incomplete equity history")
        sigma = max(row["volatility_20"], 0.0001)
        downside = math.sqrt(sum(x * x for x in changes if x < 0) / 20)
        row["momentum_scaled_20"] = row["momentum_20"] / sigma
        row["downside_ratio_20"] = downside / sigma
        if i >= EQUITY_WARMUP:
            row["macd_scaled_dif"] = dif[i] / values[i] / sigma


def equity_observations(rows):
    prices = np.array([float(row["value"]) for row in rows])
    dif = ema(prices, 12) - ema(prices, 26)
    slow = ema(prices, 50)
    previous = None
    for i, row in enumerate(rows):
        vote = None
        if math.isfinite(slow[i]):
            vote = int(dif[i] > 0 and prices[i] > slow[i]) - int(dif[i] < 0 and prices[i] < slow[i])
        yield (
            row["trade_date"],
            (
                previous,
                row["return_1d"],
                prices[i],
                vote,
                float(dif[i]) if math.isfinite(dif[i]) else None,
                float(slow[i]) if math.isfinite(slow[i]) else None,
                row["momentum_20"] if row["window_status"] == "ok" else None,
                row.get("rsi_14") if row["window_status"] == "ok" else None,
            ),
        )
        previous = row["trade_date"]


def matrix(window):
    """Row-major in EQUITIES order. An undefined pair prevents the six-pair mean."""
    if len(window) < 60:
        return None, None, None
    values = np.asarray(window)
    covariance = np.cov(values, rowvar=False, ddof=1)
    constant = np.ptp(values, axis=0) == 0
    covariance[constant, :] = covariance[:, constant] = 0
    scale = np.sqrt(np.diag(covariance))
    denom = np.outer(scale, scale)
    corr = np.divide(covariance, denom, out=np.full_like(covariance, np.nan), where=denom > 0)
    np.clip(corr, -1, 1, out=corr)
    mean = corr[np.triu_indices(4, 1)].mean()
    return (
        covariance.ravel().tolist(),
        [float(x) if np.isfinite(x) else None for x in corr.ravel()],
        float(mean) if np.isfinite(mean) else None,
    )


def equity_group(series):
    """Same-day votes, paired common dates for size, identical return intervals for joint risk."""
    quotes = [dict(equity_observations(series[code])) for code in EQUITIES]
    pairs, aligned = deque(maxlen=21), deque(maxlen=60)
    for day in sorted(set().union(*quotes)):
        size = label = covariance = corr = mean = None
        if day in quotes[0] and day in quotes[2]:
            large, small = quotes[0][day][2], quotes[2][day][2]
            pairs.append((large, small))
            if len(pairs) == 21 and all(min(pair) > 0 for pair in pairs):
                size = small / pairs[0][1] - large / pairs[0][0]
        obs = [q.get(day, (None,) * 8) for q in quotes]
        votes = [r[3] for r in obs]
        if None not in votes:
            label = "偏多" if votes.count(1) >= 3 else "偏空" if votes.count(-1) >= 3 else "震荡／分化"
        breadth = strong = None
        if len({r[0] for r in obs}) == 1 and all(r[1] is not None for r in obs):
            aligned.append([r[1] for r in obs])
            covariance, corr, mean = matrix(aligned)
            if all(r[6] is not None and r[7] is not None for r in obs):
                breadth = sum(int(r[6] > 0) for r in obs)
                strong = sum(int(r[7] > 50) for r in obs)
        yield {
            "trade_date": day,
            "sample_count": len(aligned),
            "covariance_60": covariance,
            "correlation_60": corr,
            "mean_correlation_60": mean,
            "risk_appetite_20": size,
            "positive_momentum_count": breadth,
            "strong_rsi_count": strong,
            "votes": votes,
            "dif": [r[4] for r in obs],
            "ema50": [r[5] for r in obs],
            "reference_label": label,
        }


def confirm_equity(votes, group):
    """Keep the three-vote label intact. Only resolve mixed, non-defensive days."""
    up, down = votes.count(2), votes.count(0)
    base = "偏多" if up >= 3 else "偏空" if down >= 3 else "震荡／分化"
    breadth, strong = group["positive_momentum_count"], group["strong_rsi_count"]
    corr, appetite = group["mean_correlation_60"], group["risk_appetite_20"]
    if len(votes) != 4 or None in votes:
        return None, "incomplete"
    if None in (breadth, strong, corr, appetite):
        return base, "incomplete"
    if down == 0 and breadth >= 3 and strong >= 3:
        if up == 2:
            return "偏多", "two_votes"
        if up == 1 and corr >= 0.70 and appetite >= 0:
            return "偏多", "risk_on"
    return base, "unchanged"


def liquidity(indicators, *, warehouse=None):
    observations = inputs.turnover_observations(indicators, warehouse=warehouse)
    prior = deque(maxlen=20)
    for day, (amount, row) in sorted(observations.items()):
        base = math.fsum(prior) / 20 if len(prior) == 20 else None
        yield {
            "observation_date": day,
            "turnover_trillion": float(amount),
            "sample_count": len(prior),
            "liquidity_20": float(amount) / base - 1 if base else None,
            "source_file_id": row["source_file_id"],
            "source_sheet": row["source_sheet"],
            "source_row": int(row["source_row"]),
            "source_column": row["source_column"],
        }
        prior.append(float(amount))
