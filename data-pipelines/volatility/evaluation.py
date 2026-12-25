"""Historical validation and a row-by-row reference for the Java stream. No selection in this module."""

import hashlib
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from risk import (
    DESIGNS,
    FEATURES,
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
    score, _ = levels["pooled"]
    flags = {"baseline": baseline, "watch": score > rule["watch"]}
    for name, setting in rule["profiles"].items():
        now, prior = levels[f"shock-{setting['gate']}"]
        flags[name] = baseline | ((now > setting["cutoff"]) & (prior <= setting["cutoff"]))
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
            "event_id": key if flags[profile][i] else None,
        }


def episode_stats(rows, field):
    # Consecutive positive forward labels overlap. Count each continuous stretch once.
    total, covered = 0, 0
    seen, prev = False, None
    for row in rows:
        if not row["outcome"]:
            prev = None
            continue
        if prev != (row["wind_code"], row["ordinal"] - 1):
            total += 1
            seen = False
        if row[field] and not seen:
            covered += 1
            seen = True
        prev = (row["wind_code"], row["ordinal"])
    return {"episodes": total, "covered": covered, "coverage": covered / total if total else None}


def summarize(rows):
    eligible = [r for r in rows if r["outcome"] is not None]
    y = np.asarray([r["outcome"] for r in eligible], dtype=bool)
    result = {}
    for name in ("baseline", "balanced", "precise", "sensitive", "watch"):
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


def resample(rows, repetitions=2000):
    """Paired month-block bootstrap. Keep same-day cross-asset shocks and adjacent labels together."""
    months = defaultdict(lambda: np.zeros(5))
    for r in rows:
        if r["outcome"] is None:
            continue
        a, b, y = r["baseline"], r["balanced"], r["outcome"]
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
    out.mkdir(parents=True, exist_ok=False)
    (out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf8")
    pq.write_table(pa.Table.from_pylist(rows), out / "reference.parquet", compression="zstd")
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
        "watch": rule["watch"],
        "sha": report["sha256"],
        "bootstrap": report["bootstrap"],
        "profile": report["profile"],
    }
    raw = json.dumps(payload, ensure_ascii=False, allow_nan=False).replace("<", "\\u003c")
    template = Path(__file__).with_name("template.html").read_text(encoding="utf8")
    target.write_text(template.replace("__RISK_PAYLOAD__", raw), encoding="utf8")
