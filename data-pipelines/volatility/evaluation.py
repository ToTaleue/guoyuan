"""Historical validation and a row-by-row reference for the Java stream. No selection in this module."""

import hashlib
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import onset
import onset_review
import pyarrow as pa
import pyarrow.parquet as pq
from persistence import persistent_flags
from risk import (
    DESIGNS,
    FEATURES,
    HORIZON,
    TRAIN,
    VALID,
    VERSION,
    counts,
    require,
    score_metrics,
    signals,
)

ONE_DAY = np.timedelta64(1, "D")


def digest(*parts):
    return hashlib.sha256("|".join(parts).encode()).hexdigest()


def read_rule(path):
    data = (path / "rule.json").read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    require(sha == (path / "rule.sha256").read_text(encoding="ascii").strip(), "Rule checksum mismatch")
    rule = json.loads(data)
    require(
        rule["version"] == VERSION
        and rule["features"] == list(FEATURES)
        and rule["train_end"] == str(TRAIN)
        and rule["validation_end"] == str(VALID),
        "Incompatible rule",
    )
    design_name = rule.get("design", "base")
    require(isinstance(design_name, str) and design_name in DESIGNS, "Unknown risk design")
    require(
        np.shape(rule["coefficients"]) == (DESIGNS[design_name],)
        and np.isfinite(rule["coefficients"]).all(),
        "Invalid coefficients",
    )
    require(0 < rule["watch"] < 1, "Invalid watch level")
    require(set(rule["profiles"]) == {"balanced", "precise", "sensitive"}, "Invalid profiles")
    for p in rule["profiles"].values():
        require(p["gate"] in (0.5, 1.0, 1.5, 2.0) and 0 < p["cutoff"] < 1, "Invalid profile")
    if "persistence" in rule:
        setting = rule["persistence"]
        require(
            isinstance(setting, dict)
            and type(setting.get("threshold")) in (int, float)
            and 0 < setting["threshold"] < 1
            and type(setting.get("gap")) is int
            and 2 <= setting["gap"] <= 20,
            "Invalid persistence settings",
        )
    if "onset" in rule:
        require(design_name == "excess-v1" and "persistence" in rule, "Incomplete discovery rule")
        onset.validate(rule["onset"])
    return rule, sha


def decisions(series, model, rule, sha, profile):
    code = series.code
    require(
        model["wind_code"] == code
        and model["measure"] == series.measure
        and model["train_end"] == str(TRAIN)
        and model["feature_version"] == "guoyuan-daily-v1",
        f"{code}: inconsistent model",
    )
    high = model["volatility_95"]
    require(high == series.scale(TRAIN), f"{code}: baseline threshold changed")
    active, eligible, truth, levels = signals(
        series, high, rule["coefficients"], TRAIN + ONE_DAY, series.days[-1],
        design_name=rule.get("design", "base"),
    )
    first_test = VALID + ONE_DAY
    test = series.eligible(first_test, series.days[-1])
    validation = series.eligible(TRAIN + ONE_DAY, VALID)
    now, previous = levels["legacy"]
    baseline = (now > 1.0) & (previous <= 1.0)
    score, prior_score = levels["pooled"]
    watch = score > rule["watch"]
    flags = {"baseline": baseline, "watch": watch, "watch_entry": watch & (prior_score <= rule["watch"])}
    for name, setting in rule["profiles"].items():
        now, prior = levels[f"shock-{setting['gate']}"]
        flags[name] = baseline | ((now > setting["cutoff"]) & (prior <= setting["cutoff"]))
    if "persistence" in rule:
        setting = rule["persistence"]
        # Run through the split, including the unscored tail of each period. No labels are consulted.
        flags["persistent"] = persistent_flags(
            active, flags["balanced"], score, prior_score, setting["threshold"], setting["gap"]
        )
    if "onset" in rule:
        config = rule["onset"]
        prediction = onset.scores(series, high, config["coefficients"])
        quiet = onset.ready(active, flags["persistent"], config["quiet"])
        addition = onset.admitted(quiet, prediction, config["threshold"], config["gap"], active)
        flags["discovery"] = flags["persistent"] | addition
    require(profile in (*rule["profiles"], "persistent", "discovery") and profile in flags, "Unavailable alert profile")
    require((~(test | validation) | (active & eligible)).all(), "Invalid split masks")
    version = digest(sha, profile)
    for i in np.flatnonzero(active):
        day = str(series.days[i])
        outcome = bool(truth[i]) if test[i] or validation[i] else None
        key = digest(
            series.batch,
            code,
            series.measure,
            day,
            "high_volatility",
            model["feature_version"],
            model["model_version"],
            version,
        )
        yield {
            "wind_code": code,
            "trade_date": day,
            "measure": series.measure,
            "batch_id": series.batch,
            "model_version": model["model_version"],
            "rule_version": version,
            "ordinal": int(i),
            "split": "test" if series.days[i] >= first_test else "validation",
            "outcome": outcome,
            "score": float(score[i]),
            "shock": float(series.raw[i, 4] / high),
            "vol20": float(series.raw[i, 0]),
            "volatility_95": high,
            **{k: bool(v[i]) for k, v in flags.items()},
            "persistent_reminder": profile in ("persistent", "discovery")
            and bool(flags["persistent"][i] and not flags["balanced"][i]),
            **({
                "onset_score": float(prediction[i]) if np.isfinite(prediction[i]) else None,
                "onset_alert": bool(addition[i]), "onset_ready": bool(quiet[i]),
            } if profile == "discovery" else {}),
            "event_id": key if flags[profile][i] else None,
        }


def episode_starts(rows, field):
    """First detection offset in each continuous positive stretch, in asset observations."""
    found, prev = {}, None
    for row in rows:
        if not row["outcome"]:
            prev = None
            continue
        if prev != (row["wind_code"], row["ordinal"] - 1):
            start = row["wind_code"], row["ordinal"]
            found[start] = None
        if row[field] and found[start] is None:
            found[start] = row["ordinal"] - start[1]
        prev = (row["wind_code"], row["ordinal"])
    return found


def episode_stats(rows, field):
    starts = episode_starts(rows, field)
    total, covered = len(starts), sum(v is not None for v in starts.values())
    return {"episodes": total, "covered": covered, "coverage": covered / total if total else None}


def added_coverage(rows, before, after):
    """Separate more notifications from earlier or genuinely new detections. Inputs sorted by asset, day."""
    a, b = episode_starts(rows, before), episode_starts(rows, after)
    require(all(not row[before] or row[after] for row in rows), "Additional coverage lost a primary signal")
    added = [row for row in rows if not row[before] and row[after] and row["outcome"] is not None]
    gains = [old - b[key] for key, old in a.items() if old is not None and b[key] < old]
    return {
        "episodes": len(a),
        "before": sum(v is not None for v in a.values()),
        "after": sum(v is not None for v in b.values()),
        "new_episodes": sum(a[key] is None and b[key] is not None for key in a),
        "earlier_episodes": len(gains),
        "observations_gained": sum(gains),
        "first_day": sum(v == 0 for v in b.values()),
        "extra_signals": len(added),
        "extra_hits": sum(int(row["outcome"]) for row in added),
    }


def concentration(rows, before, after, group_key):
    """Omit each whole month or asset from both sides. Do not refit or reset the decision history."""
    groups = defaultdict(lambda: np.zeros(5, dtype=np.int64))
    for row in rows:
        if row["outcome"] is None:
            continue
        a, b, y = row[before], row[after], row["outcome"]
        groups[group_key(row)] += (a, b, y, a and y, b and y)
    if len(groups) < 2:
        return None
    peak = max(sorted(groups), key=lambda k: groups[k][4] - groups[k][3])
    values = np.array(list(groups.values()))
    total = values.sum(axis=0)
    a, b, y, ha, hb = (total - values).T

    def limits(delta):
        finite = delta[np.isfinite(delta)]
        return [float(finite.min()), float(finite.max())] if finite.size else None

    with np.errstate(divide="ignore", invalid="ignore"):
        ranges = {
            "precision": limits(hb / b - ha / a),
            "recall": limits((hb - ha) / y),
            "f1": limits(2 * hb / (b + y) - 2 * ha / (a + y)),
        }
    x, z, _, hit_x, hit_z = (total - groups[peak]).tolist()
    return {
        "groups": len(groups),
        "delta_range": ranges,
        "peak": peak if groups[peak][4] > groups[peak][3] else None,
        "peak_extra_hits": int(groups[peak][4] - groups[peak][3]),
        "without_peak": {"before_hits": hit_x, "before_signals": x, "after_hits": hit_z, "after_signals": z},
    }


def episode_diagnostics(rows, base, proposed, history, gate, gap):
    """Post-hoc only. The first label's five changes can include days with no scorable label yet."""
    primary, alerts = episode_starts(rows, base), episode_starts(rows, proposed)
    watch, entry = episode_starts(rows, "watch"), episode_starts(rows, "watch_entry")
    missed = {"watch_entry": 0, "ongoing_watch": 0, "below_watch": 0}
    timing = {"before": 0, "on": 0, "after": 0, "no_shock": 0}
    base_before = prior = unknown = 0
    for (code, start), offset in alerts.items():
        key = code, start
        if offset is None:
            if entry[key] is not None:
                missed["watch_entry"] += 1
            elif watch[key] is not None:
                missed["ongoing_watch"] += 1
            else:
                missed["below_watch"] += 1
            continue
        future = [history.get((code, start + d)) for d in range(1, HORIZON + 1)]
        require(None not in future, "Incomplete shock window for a scored episode")
        first = next((d for d, (shock, _) in enumerate(future, 1) if shock >= gate), None)
        if first is None:
            timing["no_shock"] += 1
            continue
        base_before += int(primary[key] is not None and primary[key] < first)
        if offset >= first:
            timing["on" if offset == first else "after"] += 1
            continue
        timing["before"] += 1
        previous = [history.get((code, start - d)) for d in range(1, gap + 1)]
        if any(item and item[1] for item in previous):
            prior += 1
        elif None in previous:
            unknown += 1
    return {
        "missed": missed, "timing": timing, "gate": gate, "gap": gap,
        "balanced_before": base_before, "before_with_prior": prior, "prior_unknown": unknown,
    }


def coverage_study(rows, base, proposed, *, history, gate, gap):
    # A watch entry is a non-paging flag. Never add it to the event stream or include it in alert precision.
    enriched = [{**row, "combined": row[proposed] or row["watch_entry"]} for row in rows]
    return {
        "reminders": added_coverage(rows, base, proposed),
        "watch_entries": added_coverage(enriched, proposed, "combined"),
        "diagnostics": episode_diagnostics(rows, base, proposed, history, gate, gap) if gap else None,
        "by_month": concentration(rows, base, proposed, lambda r: r["trade_date"][:7]),
        "by_asset": concentration(rows, base, proposed, lambda r: r["wind_code"]),
    }


def summarize(rows):
    eligible = [r for r in rows if r["outcome"] is not None]
    y = np.asarray([r["outcome"] for r in eligible], dtype=bool)
    result = {}
    for name in ("baseline", "balanced", "precise", "sensitive", "watch", "persistent", "discovery"):
        if name in ("persistent", "discovery") and (not rows or name not in rows[0]):
            continue
        signal = np.asarray([r[name] for r in eligible], dtype=bool)
        result[name] = {
            **counts(signal, y),
            **episode_stats(eligible, name),
            "all_signals": sum(r[name] for r in rows),
        }
    return result


def by_field(rows, field):
    groups = defaultdict(list)
    for row in rows:
        groups[row[field]].append(row)
    return {key: summarize(group) for key, group in groups.items()}


def resample(rows, repetitions=2000, *, before="baseline", after="balanced"):
    """Paired month-block bootstrap. Keep same-day cross-asset shocks and adjacent labels together."""
    months = defaultdict(lambda: np.zeros(5))
    for r in rows:
        if r["outcome"] is None:
            continue
        a, b, y = r[before], r[after], r["outcome"]
        months[r["trade_date"][:7]] += (a, b, y, a and y, b and y)
    if len(months) < 3:
        return None
    draws = np.random.default_rng(2026).integers(0, len(months), (repetitions, len(months)))
    a, b, y, ha, hb = np.asarray(list(months.values()))[draws].sum(axis=1).T
    with np.errstate(divide="ignore", invalid="ignore"):
        differences = {
            "precision": hb / b - ha / a,
            "recall": (hb - ha) / y,
            "f1": 2 * hb / (b + y) - 2 * ha / (a + y),
        }
    return {
        "months": len(months),
        "repetitions": repetitions,
        "delta_95": {
            name: np.quantile(v[np.isfinite(v)], [0.025, 0.975]).tolist() if np.isfinite(v).any() else None
            for name, v in differences.items()
        },
    }


def audit(series, folder, selected, profile, out):
    rule, sha = read_rule(selected)
    models = json.loads((folder / "models.json").read_text(encoding="utf8"))
    rows = [r for s in series for r in decisions(s, models[s.code], rule, sha, profile)]
    require(rows, "No predicted observations")
    original = pq.read_table(
        folder / "ads_alert_candidate.parquet",
        columns=["wind_code", "trade_date"],
        filters=[("kind", "=", "high_volatility")],
    ).to_pylist()
    baseline = sorted((r["wind_code"], str(r["trade_date"])) for r in original)
    require(
        baseline == [(r["wind_code"], r["trade_date"]) for r in rows if r["baseline"]],
        "Original alert identities differ",
    )
    split = by_field(rows, "split")
    earlier = json.loads((folder / "report.json").read_text(encoding="utf8"))["totals"]
    for name, groups in split.items():
        for field in ("eligible", "outcomes", "hits", "signals"):
            require(groups["baseline"][field] == earlier[name][field], f"Baseline mismatch: {name} {field}")
    test = [r for r in rows if r["split"] == "test"]
    scored = [r for r in test if r["outcome"] is not None]
    report = {
        "profile": profile,
        "design": rule.get("design", "base"),
        "test_scores": score_metrics([r["outcome"] for r in scored], [r["score"] for r in scored]),
        "sha256": sha,
        "rule_version": digest(sha, profile),
        "assets": len(series),
        "rows": len(rows),
        "events": sum(r[profile] for r in rows),
        "splits": split,
        "by_measure": by_field(test, "measure"),
        "by_asset": by_field(test, "wind_code"),
        "bootstrap": resample(test),
    }
    if "persistence" in rule:
        report["persistence"] = rule["persistence"]
        report["reminder_bootstrap"] = resample(test, before="balanced", after="persistent")
        history = {(r["wind_code"], r["ordinal"]): (r["shock"], r["persistent"]) for r in rows}
        report["coverage_study"] = coverage_study(
            scored, "balanced", "persistent", history=history,
            gate=rule["profiles"]["balanced"]["gate"], gap=rule["persistence"]["gap"],
        )
    if "onset" in rule:
        trace = []
        study = onset_review.review(series, rule, trace=trace)
        for field in ("eligible", "outcomes", "hits", "signals", "false_positives"):
            require(study["combined"][field] == split["test"]["discovery"][field], "Inconsistent onset audit")
        require(study["covered"] == split["test"]["discovery"]["covered"], "Inconsistent onset episodes")
        report["onset_study"] = study
        report["onset_bootstrap"] = resample(test, before="persistent", after="discovery")
        report["onset_sensitivity"] = {
            "by_asset": concentration(scored, "persistent", "discovery", lambda r: r["wind_code"]),
            "by_month": concentration(scored, "persistent", "discovery", lambda r: r["trade_date"][:7]),
        }
    out.mkdir(parents=True, exist_ok=False)
    (out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf8")
    pq.write_table(pa.Table.from_pylist(rows), out / "reference.parquet", compression="zstd")
    if "onset" in rule:
        pq.write_table(pa.Table.from_pylist(trace), out / "onset_episodes.parquet", compression="zstd")
    render(report, rows, rule, out / "report.html")
    return report


def render(report, rows, rule, target):
    # Embed aggregates only. Never include the training weights, original market values or future labels.
    stats = {}
    for split in report["splits"]:
        part = [r for r in rows if r["split"] == split]
        stats[split] = {
            "all": report["splits"][split],
            "assets": by_field(part, "wind_code"),
            "measures": by_field(part, "measure"),
            "first": min(r["trade_date"] for r in part),
            "last": max(r["trade_date"] for r in part),
        }
    payload = {
        "stats": stats,
        "design": report["design"],
        "profiles": rule["profiles"],
        "persistence": rule.get("persistence"),
        "reminder_bootstrap": report.get("reminder_bootstrap"),
        "coverage_study": report.get("coverage_study"),
        "onset_study": report.get("onset_study"),
        "onset_bootstrap": report.get("onset_bootstrap"),
        "onset_sensitivity": report.get("onset_sensitivity"),
        "watch": rule["watch"],
        "sha": report["sha256"],
        "bootstrap": report["bootstrap"],
        "profile": report["profile"],
    }
    raw = json.dumps(payload, ensure_ascii=False, allow_nan=False).replace("<", "\\u003c")
    template = Path(__file__).with_name("template.html").read_text(encoding="utf8")
    target.write_text(template.replace("__RISK_PAYLOAD__", raw), encoding="utf8")
