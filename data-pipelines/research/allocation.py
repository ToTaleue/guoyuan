"""Four-index research simulation. A signal at close t is executed at close t+1."""

import csv
from datetime import date

import numpy as np
import pyarrow.parquet as pq

CODES = ("000300.SH", "000905.SH", "000852.SH", "399006.SZ")
EXPOSURE = {"偏多": 1.0, "震荡／分化": 0.8, "偏空": 0.5}
STRATEGIES = ("equal", "inverse", "regime")
TEST = date(2025, 1, 1)


def inverse(covariance, cap=0.45):
    """Cap single-name weights before reserving cash. No leverage, no shorts."""
    variance = np.diag(np.reshape(covariance, (4, 4)))
    if not np.all(np.isfinite(variance) & (variance > 0)) or not (0.25 <= cap <= 1):
        raise ValueError("Nonpositive variance or infeasible weight cap")
    raw = 1 / np.sqrt(variance)
    allocated = np.zeros(4)
    free = np.ones(4, dtype=bool)
    while free.any():
        proposed = raw[free] * ((1 - allocated.sum()) / raw[free].sum())
        if np.max(proposed) <= cap:
            allocated[free] = proposed
            break
        over = np.flatnonzero(free)[proposed > cap]
        allocated[over] = cap
        free[over] = False
    return allocated


def inputs(daily):
    table = pq.read_table(
        daily / "dws_asset_daily.parquet",
        columns=["trade_date", "wind_code", "value"],
        filters=[("wind_code", "in", list(CODES)), ("trade_date", ">=", date(2023, 12, 1))],
    )
    prices = {code: {} for code in CODES}
    for r in table.to_pylist():
        series = prices[r["wind_code"]]
        if r["trade_date"] in series or r["value"] <= 0:
            raise ValueError("Invalid index close")
        series[r["trade_date"]] = float(r["value"])
    days = sorted(set.intersection(*(set(p) for p in prices.values())))
    levels = np.asarray([[prices[code][day] for code in CODES] for day in days])
    covariance = {
        r["trade_date"]: r["covariance_60"]
        for r in pq.read_table(
            daily / "dws_cn_equity.parquet", columns=["trade_date", "covariance_60"]
        ).to_pylist()
    }
    table = pq.read_table(daily / "ads_cn_equity_regime.parquet")
    labels = {}
    for key in ("model_label", "context_label"):
        if key not in table.column_names and key == "context_label":
            continue
        values = {r["trade_date"]: r[key] for r in table.select(["trade_date", key]).to_pylist()}
        if not values or min(values) < date(2024, 1, 1) or not set(values.values()) <= EXPOSURE.keys():
            raise ValueError("Expected post-training group predictions")
        labels[key] = values
    return days, levels, covariance, labels


def simulate(days, levels, covariance, labels, strategy, fee_bp):
    if strategy not in (*STRATEGIES, "context") or fee_bp < 0:
        raise ValueError("Unknown allocation or fee")
    positions = np.zeros(4)
    start = None
    records = []
    for i in range(2, len(days)):
        signal, execution, end = days[i - 2 : i + 1]
        available = signal in labels and covariance.get(signal) is not None
        if start is None:
            if not available:
                continue
            start = i
        turnover = 0.0
        rebalance = (i - start) % 5 == 0 and available
        if rebalance:
            target = np.full(4, 0.25) if strategy == "equal" else inverse(covariance[signal])
            if strategy in ("regime", "context"):
                target *= EXPOSURE[labels[signal]]
            turnover = float(np.abs(target - positions).sum())
            positions = target
        daily = levels[i] / levels[i - 1] - 1
        gross = float(daily @ positions)
        net = (1 - fee_bp * 1e-4 * turnover) * (1 + gross) - 1
        records.append(
            {
                "day": end.isoformat(),
                "strategy": strategy,
                "signal": signal.isoformat() if rebalance else "",
                "execution": execution.isoformat() if rebalance else "",
                "regime": labels[signal] if rebalance else "",
                "fee_bp": fee_bp,
                "turnover": turnover,
                "cash": float(1 - positions.sum()),
                **dict(zip(CODES, positions.tolist(), strict=True)),
                "gross_return": gross,
                "net_return": net,
            }
        )
        # Mark to market before the next rebalance. Cash earns 0. Use current returns only after execution.
        positions = positions * (1 + daily) / (1 + gross)
    return records


def metrics(records):
    if len(records) < 2:
        raise ValueError("Insufficient days")
    returns = np.asarray([r["net_return"] for r in records])
    nav = np.r_[1.0, np.cumprod(1 + returns)]
    return {
        "start": records[0]["day"],
        "end": records[-1]["day"],
        "days": len(records),
        "net_return": float(nav[-1] - 1),
        "annual_volatility": float(np.std(returns, ddof=1) * np.sqrt(252)),
        "max_drawdown": float((nav / np.maximum.accumulate(nav) - 1).min()),
        "turnover": sum(r["turnover"] for r in records),
        "rebalance_days": sum(bool(r["execution"]) for r in records),
    }


def research(daily, path):
    days, levels, covariance, labels = inputs(daily)
    strategies = (*STRATEGIES, "context") if "context_label" in labels else STRATEGIES
    results = {}
    with path.open("x", newline="", encoding="utf-8-sig") as output:
        writer = None
        for strategy in strategies:
            states = labels["context_label" if strategy == "context" else "model_label"]
            results[strategy] = {}
            for fee in [0, 5, 10]:
                rows = simulate(days, levels, covariance, states, strategy, fee)
                results[strategy][str(fee)] = {
                    "validation": metrics([r for r in rows if r["day"] < TEST.isoformat()]),
                    "test": metrics([r for r in rows if r["day"] >= TEST.isoformat()]),
                }
                if fee == 5:
                    if writer is None:
                        writer = csv.DictWriter(output, fieldnames=list(rows[0]))
                        writer.writeheader()
                    writer.writerows(rows)
    return {
        "codes": list(CODES),
        "cap": 0.45,
        "gross_exposure": EXPOSURE,
        "rebalance_period": 5,
        "cost_bp": 5,
        "execution_lag": 1,
        "annual_days": 252,
        "results": results,
    }
