# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Reconstruct every event from the batch reference and compare model explanations in PCA space."""

import argparse
import json
from collections import Counter
from itertools import groupby
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
from verify_features import query, same, technical


def require(value, message):
    if not value:
        raise AssertionError(message)


def explanations(asset, actual, model):
    indices = np.array([i for i, v in enumerate(actual["state"].to_pylist()) if v is not None], dtype=int)
    keys = model["features"]
    if len(indices) == 0:
        return 0
    z = (np.column_stack([asset[k].to_numpy() for k in keys])[indices] - model["mean"]) / model["scale"]
    axes = np.asarray(model["axes"])
    centers = np.asarray(model["centers"])
    distances = np.square((z @ axes.T)[:, None, :] - centers[None, :, :]).sum(axis=2)
    order = np.argsort(distances, axis=1, kind="stable")
    winner, alternative = order[:, 0], order[:, 1]
    observed = actual.take(indices)
    require(all(k == keys for k in observed["model_features"].to_pylist()), "Changed feature order")
    same("state", observed["state"].to_numpy(), winner)
    require(
        observed["runner_up_name"].to_pylist() == [model["profiles"][k]["name"] for k in alternative],
        "Wrong alternate state",
    )
    contributions = np.square(z - centers[alternative] @ axes) - np.square(z - centers[winner] @ axes)
    margin = np.sort(distances, axis=1)[:, 1] - np.min(distances, axis=1)
    same("local contribution", observed["feature_contributions"].to_pylist(), contributions)
    same("distance margin", observed["distance_margin_sq"].to_numpy(), margin)
    same("additivity", contributions.sum(axis=1), margin)
    return len(indices)


def scores(asset, price):
    changes = asset["return_1d" if price else "yield_change_1d_bp"].to_numpy()
    result = np.full(len(asset), np.nan)
    if len(changes) > 20:
        history = np.lib.stride_tricks.sliding_window_view(changes, 20)[:-1]
        dev = history.std(axis=1, ddof=1)
        valid = (dev > 0) & (np.ptp(history, axis=1) > 0)
        np.divide(changes[20:] - history.mean(axis=1), dev, out=result[20:], where=valid)
    return result


def switches(states, z, limit, confirm, horizon):
    # Derive confirmed transitions from runs instead of the online state machine.
    stable = None
    start = last_switch = 0
    result = {}
    for name, run in groupby(enumerate(states), key=lambda pair: pair[1]):
        indices = [i for i, _ in run]
        if name is None:
            start = last_switch = indices[-1] + 1
            stable = None
            continue
        if len(indices) < confirm or name == stable:
            continue
        if stable is not None:
            today = indices[confirm - 1]
            first = max(start, last_switch, today - horizon)
            shocks = np.flatnonzero(abs(z[first:today]) >= limit)
            result[today] = (stable, indices[0], first + shocks[-1] if shocks.size else None)
            last_switch = today
        stable = name
    return result


def verify(project, directory):
    market = pq.read_table(directory / "dws_asset_daily.parquet").sort_by(
        [("wind_code", "ascending"), ("trade_date", "ascending")]
    )
    models = json.loads((directory / "models.json").read_bytes())
    source = query(
        project,
        """
        SELECT wind_code, trade_date, state, state_name, model_features, feature_contributions,
               runner_up_name, distance_margin_sq, anomaly_z_20, event_types, event_id, event_rule_id,
               event_z, event_confirm, event_horizon, previous_state_name, switch_start, cep_start, cep_start_z
        FROM guoyuan.daily FINAL ORDER BY wind_code,trade_date
    """,
    )
    for col in ("wind_code", "trade_date"):
        require(market[col].to_pylist() == source[col].to_pylist(), f"Different {col}")
    for col in ("event_rule_id", "event_z", "event_confirm", "event_horizon"):
        require(len(source[col].unique()) == 1, f"Inconsistent {col}")
    params = [source[col][0].as_py() for col in ("event_z", "event_confirm", "event_horizon")]
    evidence = query(project, """
        SELECT event_id, event_rule_id, wind_code, trade_date, shock_date, shock_z, gap
        FROM guoyuan.cep_match FINAL
    """).to_pylist()
    native = {row["event_id"]: row for row in evidence}
    require(len(native) == len(evidence), "Duplicate CEP evidence")
    rule = source["event_rule_id"][0].as_py()
    ids, counts = set(), Counter()
    start = 0
    for code, size in sorted(Counter(market["wind_code"].to_pylist()).items()):
        asset, actual = market.slice(start, size), source.slice(start, size)
        start += size
        counts["explanations"] += explanations(asset, actual, models[code])
        price = asset["measure"][0].as_py() == "close"
        cross = (
            technical(np.array(asset["value"].to_pylist(), dtype=float))["macd_cross"]
            if price
            else np.zeros(size)
        )
        z = scores(asset, price)
        same(code + " z", actual["anomaly_z_20"].to_numpy(), z, absolute=1e-8)
        states, dates = actual["state_name"].to_pylist(), actual["trade_date"].to_pylist()
        transitions = switches(states, z, *params)
        rows = actual.select(
            ["event_id", "event_types", "previous_state_name", "switch_start", "cep_start", "cep_start_z"]
        ).to_pylist()
        for i, row in enumerate(rows):
            flags = []
            if abs(cross[i]) == 1:
                flags.append("macd_bullish" if cross[i] > 0 else "macd_bearish")
            if abs(z[i]) >= params[0]:
                flags.append("shock_up" if z[i] > 0 else "shock_down")
            if i in transitions:
                flags.append("regime_switch")
                stable, first, shock = transitions[i]
                require(
                    row["previous_state_name"] == stable and row["switch_start"] == dates[first],
                    f"Wrong transition {code} {dates[i]}",
                )
                if shock is not None:
                    flags.append("shock_then_switch")
                    require(row["cep_start"] == dates[shock], "Wrong CEP start")
                    same("CEP score", row["cep_start_z"], z[shock], absolute=1e-8)
                    match = native.pop(row["event_id"], None)
                    require(match and match["event_rule_id"] == rule and match["wind_code"] == code,
                            f"Missing CEP evidence {code} {dates[i]}")
                    require(match["trade_date"] == dates[i] and match["shock_date"] == dates[shock]
                            and match["gap"] == i - shock, "Wrong native CEP interval")
                    same("Native CEP shock", match["shock_z"], z[shock], absolute=1e-8)
            require(row["event_types"] == flags, f"Incorrect flags {code} {dates[i]} {flags}")
            require(bool(row["event_id"]) == bool(flags), "Missing or extra event identity")
            if flags:
                require(row["event_id"] not in ids, "Duplicate event identity")
                ids.add(row["event_id"])
            counts.update(flags)
    require(not native, "Extra native CEP evidence")
    return dict(rows=len(market), event_rows=len(ids), native_cep=len(evidence), **counts, mismatches=0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--expected", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(args.project, args.expected), indent=2))
