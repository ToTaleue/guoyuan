"""Evaluate a later, append-only DWS batch without refitting or restarting either alert clock."""

import hashlib
import json

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from calm_review import study
from evaluation import read_rule
from onset_review import extra, summarize, tracks
from persistence import blocks
from risk import HORIZON, TRAIN, VALID, load, require

SOURCE = "dws_asset_daily.parquet"
INPUTS = [
    "wind_code", "trade_date", "measure", "unit", "value", "window_status", "feature_version",
    "return_1d", "yield_change_1d_bp", "volatility_20",
]
TIMES = ["available_at", "source_available_at"]


def checksum(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inputs(folder):
    manifest = folder / "manifest.json"
    expected = json.loads(manifest.read_bytes())["files"][SOURCE]["sha256"]
    require(checksum(folder / SOURCE) == expected, "Corrupt daily snapshot")
    return pq.read_table(folder / SOURCE, columns=[*INPUTS, "batch_id", *TIMES]).sort_by(
        [("wind_code", "ascending"), ("trade_date", "ascending")]
    )


def append_boundary(old, new):
    require(len(old) and len(new), "Missing daily observations")
    [batch] = old["batch_id"].unique().to_pylist()
    [current] = new["batch_id"].unique().to_pylist()
    boundary = old["trade_date"].to_numpy().max()
    require(boundary >= VALID, "Reference must include the calibration period")
    prior = new.filter(new["trade_date"].to_numpy() <= boundary)
    require(prior.select(INPUTS).equals(old.select(INPUTS)), "Historical inputs changed or were backfilled")
    require(set(new["wind_code"].unique().to_pylist()) == set(old["wind_code"].unique().to_pylist()),
            "New assets require separate calibration")
    require(len(new) == len(old) or batch != current, "A changed snapshot must have a new batch ID")
    return batch, current, boundary


def ordered_times(table, eligible):
    """Input pair must be available strictly before each of the five future observations."""
    require(all(isinstance(table[k].type, pa.TimestampType) and table[k].type.tz for k in TIMES),
            "Availability timestamps require a time zone")
    known, source = (table[k].cast(pa.timestamp("us")).to_numpy() for k in TIMES)
    i = np.flatnonzero(eligible)
    i = i[i > 0]
    latest = np.maximum(known[i], known[i - 1])
    ok = (source[i] <= known[i]) & (source[i - 1] <= known[i - 1])
    for step in range(1, HORIZON + 1):
        ok &= latest < source[i + step]
    return int(ok.sum())


def forward(reference, daily):
    rule, sha = read_rule(reference / "rule")
    require("onset" in rule, "Expected a frozen discovery rule")
    summary = reference / "research" / "summary"
    report = summary / "research.json"
    require(checksum(report) == (summary / "research.sha256").read_text().strip(), "Corrupt research file")
    frozen = json.loads(report.read_bytes())
    old, new = inputs(reference / "daily"), inputs(daily)
    batch, current, boundary = append_boundary(old, new)
    require(frozen["batch_id"] == batch and frozen["alerts"]["rule_sha256"] == sha
            and checksum(reference / "daily" / "manifest.json") == frozen["daily_manifest_sha256"],
            "Reference inputs and rule must match the same frozen run")
    last = new["trade_date"].to_numpy().max()
    report = {
        "reference_batch": batch, "batch": current, "rule_sha256": sha, "after": str(boundary),
        "through": str(last), "new_rows": len(new) - len(old),
    }
    if last == boundary:
        return {**report, "status": "no_new_dates"}

    universe = load(daily / SOURCE, through=None)
    profile = rule["profiles"]["balanced"]
    parts = blocks(universe, rule["coefficients"], TRAIN, TRAIN + np.timedelta64(1, "D"),
                   last, profile, rule["design"])
    require(len(parts) == len(universe), "All assets need a frozen training scale and evaluation history")
    # Replay the entire prefix. Only dates after the previous snapshot count, including for the labels.
    times = 0
    offset = 0
    for b, s in zip(parts, universe, strict=True):
        b.eligible &= b.days > boundary
        mask = s.eligible(boundary + np.timedelta64(1, "D"), last)
        require(b.code == s.code and mask.sum() == b.eligible.sum(), "Inconsistent forward split")
        times += ordered_times(new.slice(offset, len(s.days)), mask)
        offset += len(s.days)
    setting = rule["onset"]
    current_tracks = list(tracks(universe, parts, TRAIN, rule, setting["coefficients"]))
    review = summarize(current_tracks, rule, setting["threshold"])
    if "calm_review" in frozen["alerts"].get("test", {}):
        selection = reference / "research" / "selection.json"
        require(checksum(selection) == frozen["audit"]["selection.json"], "Corrupt review selection")
        settings = json.loads(selection.read_bytes())["calm_review"]
        report["calm_review"] = study(universe, parts, rule, sha, settings, after=boundary)
    pending = 0
    for t in current_tracks:
        flags = t.baseline | extra(t, setting["threshold"], setting["gap"])
        pending += int((flags & (t.block.days > boundary) & ~t.block.eligible).sum())
    n = review["combined"]["eligible"]
    return {
        **report, "status": "awaiting_labels" if not n else "ordered_times" if times == n else "business_dates_only",
        "ordered_input_label_pairs": times, "unscored_alerts": pending, "study": review,
    }
