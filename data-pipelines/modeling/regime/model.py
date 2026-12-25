"""Regime Studio's frozen, seeded three-state baseline, refitted on Guoyuan units."""

import hashlib
import json
from datetime import date

import numpy as np

from .features import EQUITIES, EQUITY_VERSION, EQUITY_WARMUP, VERSION
from .inputs import check

TRAIN_START = date(2010, 1, 1)
MODEL = "daily-pca-kmeans-v1"
PRICE = ("momentum_20", "volatility_20", "return_1d", "drawdown_20", "reversal_5", "trend_20")
EQUITY = ("momentum_scaled_20", "volatility_20", "rsi_14", "downside_ratio_20", "macd_scaled_dif")
YIELD = ("momentum_20", "volatility_20", "yield_change_1d_bp", "drawdown_20")


def digest(value):
    raw = json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def kmeans(x):
    """K-means++ with ten deterministic starts. Keep the lowest training inertia."""
    if len(np.unique(x, axis=0)) < 3:
        return None
    rng = np.random.default_rng(42)
    best = None
    for _ in range(10):
        centers = [x[rng.integers(len(x))]]
        for _ in range(2):
            d2 = np.min(((x[:, None] - np.array(centers)) ** 2).sum(axis=2), axis=1)
            centers.append(x[rng.choice(len(x), p=d2 / d2.sum())])
        centers = np.array(centers)
        for _ in range(100):
            distances = ((x[:, None] - centers) ** 2).sum(axis=2)
            labels = distances.argmin(axis=1)
            updated = np.array(
                [
                    x[labels == k].mean(axis=0) if np.any(labels == k) else x[distances.min(axis=1).argmax()]
                    for k in range(3)
                ]
            )
            converged = np.allclose(centers, updated, atol=1e-8, rtol=0)
            centers = updated
            if converged:
                break
        distances = ((x[:, None] - centers) ** 2).sum(axis=2)
        labels = distances.argmin(axis=1)
        inertia = float(distances.min(axis=1).sum())
        if len(set(labels)) == 3 and (best is None or inertia < best[0]):
            best = inertia, centers, labels
    return best


def fit(rows, train_end, *, names=None):
    training = [r for r in rows if TRAIN_START <= r["trade_date"] <= train_end and r["window_status"] == "ok"]
    if len(training) < 60:
        return None
    first = training[0]
    bond = first["measure"] == "yield"
    default = YIELD if bond else PRICE
    names = default if names is None else tuple(names)
    enhanced = names != default
    # The alert scale must use every eligible daily window, including pre-DIF days.
    high = float(np.quantile([r["volatility_20"] for r in training], 0.95))
    if enhanced:
        check(
            not bond and first["wind_code"] in EQUITIES
            and names[:2] == EQUITY[:2] and names == tuple(k for k in EQUITY if k in names),
            "Invalid equity model features",
        )
        # All ablations use the full model's warm-up, even when DIF is held out.
        training = [
            r for r in rows[EQUITY_WARMUP:]
            if TRAIN_START <= r["trade_date"] <= train_end and r["window_status"] == "ok"
        ]
        if len(training) < 60:
            return None
        check(all(r.get("macd_scaled_dif") is not None for r in training), "Missing equity input history")
    raw = np.array([[r[k] for k in names] for r in training], dtype=float)
    check(np.isfinite(raw).all(), "Invalid training feature")
    mean, scale = raw.mean(axis=0), raw.std(axis=0)
    # Preserve the first (economically preferred) member of near-collinear pairs.
    selected = []
    for col in np.flatnonzero(scale > 1e-12):
        if all(abs(np.corrcoef(raw[:, col], raw[:, j])[0, 1]) < 0.98 for j in selected):
            selected.append(int(col))
    if not selected:
        return None
    z = (raw[:, selected] - mean[selected]) / scale[selected]
    _, singular, axes = np.linalg.svd(z, full_matrices=False)
    ratios = singular**2 / (singular**2).sum()
    rank = int(np.searchsorted(ratios.cumsum(), 0.95)) + 1
    axes = axes[:rank]
    # Make axis signs reproducible even when SVD returns the opposite orientation.
    axes *= np.sign(axes[np.arange(rank), np.abs(axes).argmax(axis=1)])[:, None]
    result = kmeans(z @ axes.T)
    if result is None:
        return None
    inertia, centers, labels = result
    # State semantics depend on unprojected training momentum, never on a PC's sign.
    means = np.array([raw[labels == k].mean(axis=0) for k in range(3)])
    order = means[:, 0].argsort(kind="stable")
    titles = ("利率下行", "区间震荡", "利率上行") if bond else ("防御", "震荡", "进攻")
    profiles = [
        {"name": title, "count": int((labels == k).sum()), "mean": dict(zip(names, means[k].tolist()))}
        for title, k in zip(titles, order)
    ]
    model = {
        "algorithm": MODEL,
        "feature_version": VERSION,
        "wind_code": first["wind_code"],
        "measure": first["measure"],
        "unit": first["unit"],
        "train_start": training[0]["trade_date"].isoformat(),
        "train_last": training[-1]["trade_date"].isoformat(),
        "train_end": train_end.isoformat(),
        "train_rows": len(training),
        "features": [names[k] for k in selected],
        "mean": mean[selected].tolist(),
        "scale": scale[selected].tolist(),
        "axes": axes.tolist(),
        "explained_variance": ratios[:rank].tolist(),
        "centers": centers[order].tolist(),
        "inertia": inertia,
        "profiles": profiles,
        "volatility_95": high,
    }
    if enhanced:
        model["input_version"] = EQUITY_VERSION
    model["model_version"] = digest(model)
    return model


def predict(model, rows):
    """Frozen DWS → ADS inference, shared by historical generation and row-wise replay."""
    check(
        model["algorithm"] == MODEL
        and model["feature_version"] == VERSION
        and model.get("input_version") in (None, EQUITY_VERSION)
        and model["model_version"] == digest({k: v for k, v in model.items() if k != "model_version"}),
        "Wrong or damaged model version",
    )
    if not rows:
        return []
    contract = ("wind_code", "measure", "unit", "feature_version")
    check(
        all(r["window_status"] == "ok" and all(r[k] == model[k] for k in contract) for r in rows),
        "Incompatible feature row",
    )
    fields = model["features"]
    x = np.array([[r[k] for k in fields] for r in rows], dtype=float)
    check(np.isfinite(x).all(), "Missing or non-finite model input")
    z = (x - model["mean"]) / model["scale"]
    projected = z @ np.asarray(model["axes"]).T
    distances = np.linalg.norm(projected[:, None] - model["centers"], axis=2)
    labels = distances.argmin(axis=1)
    closest = np.sort(distances, axis=1)
    separation = np.divide(
        closest[:, 1] - closest[:, 0], closest[:, 1], out=np.zeros(len(rows)), where=closest[:, 1] > 0
    )
    # The largest original-feature deviation from the chosen profile is descriptive.
    means = np.array([[p["mean"][f] for f in fields] for p in model["profiles"]])
    deviations = (x - means[labels]) / model["scale"]
    largest = np.abs(deviations).argmax(axis=1)
    return [
        {
            "state": int(k),
            "state_name": model["profiles"][k]["name"],
            "separation": float(separation[i]),
            "distance": float(closest[i, 0]),
            "deviation_feature": fields[j],
            "deviation_z": float(deviations[i, j]),
            "model_version": model["model_version"],
        }
        for i, (k, j) in enumerate(zip(labels, largest))
    ]
