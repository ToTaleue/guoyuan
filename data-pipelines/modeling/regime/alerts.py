"""Historical candidates and retrospective diagnostics. No alert.triggered publisher."""

import math
from collections import Counter
from statistics import median

from .features import EQUITY_VERSION, EQUITY_WARMUP, sample_std
from .inputs import check
from .model import digest, predict

DEFAULTS = {
    "volatility_multiplier": 1.0,
    "drawdown_threshold": 0.08,
    "drawdown_threshold_bp": 25.0,
    "consecutive": 2,
}


def rules(options=None):
    if options is None:
        options = {}
    check(isinstance(options, dict) and options.keys() <= DEFAULTS.keys(), "Unknown rule setting")
    config = {**DEFAULTS, **options}
    check(
        type(config["consecutive"]) is int and 2 <= config["consecutive"] <= 20, "Invalid consecutive count"
    )
    for name, low, high in (
        ("volatility_multiplier", 0.5, 3),
        ("drawdown_threshold", 0.01, 0.5),
        ("drawdown_threshold_bp", 1, 500),
    ):
        value = config[name]
        check(
            type(value) in (int, float) and math.isfinite(value) and low <= value <= high, f"Invalid {name}"
        )
        config[name] = float(value)
    config["rule_version"] = digest(["candidate-v1", config])
    return config


def candidate(identity, kind, actual, threshold, prior, unit):
    event_id = digest(
        [
            identity["wind_code"],
            identity["trade_date"].isoformat(),
            kind,
            identity["model_version"],
            identity["feature_version"],
            identity["rule_version"],
        ]
    )
    return dict(
        identity, event_id=event_id, kind=kind, actual=actual, threshold=threshold, previous=prior, unit=unit
    )


def replay(rows, model, config, train_end, validation_end):
    """Warm up on the training side. Never infer a crossing across a missing window."""
    # Only the extra five pre-DIF windows may be skipped. Missing live inputs must fail closed.
    warmup = EQUITY_WARMUP if model.get("input_version") == EQUITY_VERSION else 0
    forecasts = iter(predict(model, [r for r in rows[warmup:] if r["window_status"] == "ok"]))
    states, events = [], []
    previous, run = None, 0
    high = model["volatility_95"] * config["volatility_multiplier"]
    low = -config["drawdown_threshold_bp" if model["measure"] == "yield" else "drawdown_threshold"]
    for i, row in enumerate(rows):
        if i < warmup or row["window_status"] != "ok":
            previous, run = None, 0
            continue
        prediction = next(forecasts)
        state, day = prediction["state"], row["trade_date"]
        run = run + 1 if previous and previous["state"] == state else 1
        if day > train_end:
            keys = (
                "wind_code", "asset_id", "measure", "trade_date", "batch_id", "feature_version",
                "source_available_at", "available_at", "sample_count", "window_status",
            )
            identity = {k: row[k] for k in keys}
            identity.update(
                model_version=model["model_version"], split="validation" if day <= validation_end else "test"
            )
            states.append(dict(identity, **prediction, run_length=run, row_index=i))
            identity["rule_version"] = config["rule_version"]
            if previous:
                if previous["state"] != state:
                    events.append(
                        candidate(
                            identity, "state_change", state, previous["state"], previous["state"], "state"
                        )
                    )
                if previous["volatility_20"] <= high < row["volatility_20"]:
                    events.append(
                        candidate(
                            identity,
                            "high_volatility",
                            row["volatility_20"],
                            high,
                            previous["volatility_20"],
                            row["change_unit"],
                        )
                    )
                if previous["drawdown_20"] >= low > row["drawdown_20"]:
                    events.append(
                        candidate(
                            identity,
                            "drawdown",
                            row["drawdown_20"],
                            low,
                            previous["drawdown_20"],
                            row["change_unit"],
                        )
                    )
            if state == 0 and run == config["consecutive"]:
                events.append(
                    candidate(
                        identity, "persistent_state", run, config["consecutive"], run - 1, "observations"
                    )
                )
        previous = {"state": state, "volatility_20": row["volatility_20"], "drawdown_20": row["drawdown_20"]}
    return states, events


def metrics(rows, states, events, model, split):
    """Future five daily changes are used for evaluation only and cannot span the split."""
    selected = [s for s in states if s["split"] == split]
    alerts = [e for e in events if e["split"] == split]
    fired = {e["trade_date"] for e in alerts if e["kind"] == "high_volatility"}
    field = "yield_change_1d_bp" if model["measure"] == "yield" else "return_1d"
    counts = Counter()
    for index, state in enumerate(selected[:-5]):
        i = state["row_index"]
        if selected[index + 5]["row_index"] != i + 5:
            continue
        future = [r[field] for r in rows[i + 1 : i + 6]]
        outcome = sample_std(future) > model["volatility_95"]
        signal = state["trade_date"] in fired
        counts.update(eligible=1, signals=int(signal), outcomes=int(outcome), hits=int(outcome and signal))
    durations, previous = [], None
    switches = comparisons = 0
    for item in selected:
        adjacent = previous is not None and previous["row_index"] + 1 == item["row_index"]
        changed = adjacent and previous["state"] != item["state"]
        comparisons += int(adjacent)
        switches += int(changed)
        if not adjacent or changed:
            durations.append(0)
        durations[-1] += 1
        previous = item
    return dict(
        states=len(selected),
        candidates=len(alerts),
        by_kind=dict(Counter(e["kind"] for e in alerts)),
        by_state=dict(Counter(s["state_name"] for s in selected)),
        median_run=median(durations) if durations else None,
        switch_rate=switches / comparisons if comparisons else None,
        **{key: counts[key] for key in ("eligible", "signals", "outcomes", "hits")},
    )


def totals(reports):
    result = {
        name: sum(report[name] for report in reports)
        for name in ("states", "candidates", "eligible", "signals", "outcomes", "hits")
    }
    for metric, numerator, denominator in (
        ("precision", "hits", "signals"),
        ("recall", "hits", "outcomes"),
        ("base_rate", "outcomes", "eligible"),
    ):
        result[metric] = result[numerator] / result[denominator] if result[denominator] else None
    return result
