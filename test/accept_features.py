"""Check the local, authenticated workbench, not just the standalone stream port."""

import argparse
import json
import math
import os
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener


def check(value, message):
    if not value:
        raise AssertionError(message)


def validate_fields(value):
    if isinstance(value, list):
        for item in value:
            validate_fields(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            check("_" not in key, "Non-camelCase HTTP field " + key)
            validate_fields(item)


def verify_shocks(feature, assets, batch, end, stale, history):
    start = (date.fromisoformat(end) - timedelta(days=59)).isoformat()
    span = {"batchId": batch, "from": start, "to": end}
    feature("shocks", {**span, "batchId": stale}, status=409)
    feature("shocks", {**span, "from": end, "to": start}, status=400)
    feature("shocks", {**span, "from": (date.fromisoformat(start) - timedelta(days=1)).isoformat()}, status=400)
    feature("shocks", {**span, "limit": 10}, status=400)
    report = feature("shocks", span)
    check(report["version"] == "cross-shock-v1" and report["batchId"] == batch
          and report["notificationsEnabled"] is False, "Not a read-only shock review")
    days = report["days"]
    check(days and [d["tradeDate"] for d in days] == sorted({d["tradeDate"] for d in days}), "Invalid shock dates")
    prior = []
    hits = {}
    for day in days:
        check(start <= day["tradeDate"] <= end, "Shock outside date range")
        seen = set()
        check(len(day["groups"]) == len({g["assetClass"] for g in day["groups"]}), "Duplicate shock class")
        active = concentrated = 0
        for group in day["groups"]:
            size = group["active"]
            count = len(group["hits"])
            check(size >= count and group["concentrated"] == (count >= 2 and 4 * count >= size), "Shock class")
            active += size
            concentrated += group["concentrated"]
            for hit in group["hits"]:
                asset = assets[hit["windCode"]]
                check(hit["assetId"] not in seen and asset["assetId"] == hit["assetId"]
                      and asset["measure"] == hit["measure"] and asset["assetClass"] == group["assetClass"]
                      and abs(hit["change"]) >= hit["threshold"] > 0, "Incorrect shock detail")
                seen.add(hit["assetId"])
                hits[day["tradeDate"], hit["assetId"]] = hit
        check(active == day["active"] and len(seen) == day["shocks"], "Shock totals")
        if active < 20:
            check(day["systemic"] is None and day["burst"] is None, "Sparse date classified")
            continue
        flag = 4 * len(seen) >= active and concentrated >= 3
        check(day["systemic"] == flag, "Market shock classification")
        if len(prior) >= 5:
            check(day["burst"] == (flag and not any(prior[-5:])), "Incorrect first shock")
        prior.append(flag)
    # Check positive and negative examples independently against the existing daily sample.
    matched = 0
    for row in history:
        if not start <= row["tradeDate"] <= end:
            continue
        hit = hits.get((row["tradeDate"], row["assetId"]))
        change = row["yieldChange1dBp" if row["measure"] == "yield" else "return1d"]
        threshold = row["volatility95"]
        expected = (not row["simulated"] and row["qualityStatus"] == "ok" and row["modelVersion"] is not None
                    and row["modelTrainEnd"] is not None and row["tradeDate"] > row["modelTrainEnd"]
                    and threshold is not None and change is not None and abs(change) >= threshold > 0)
        check((hit is not None) == expected, "Shock membership differs from daily history")
        if hit is not None:
            check(hit["change"] == change and hit["threshold"] == threshold
                  and hit["modelVersion"] == row["modelVersion"], "Shock scale or frozen version differs")
        matched += 1
    check(matched > 0, "No daily history overlapped shock review")
    anchor = next((r for r in days if r["systemic"]), days[-1])
    exact = feature("shocks", {"batchId": batch, "from": anchor["tradeDate"], "to": anchor["tradeDate"]})
    check(exact["days"] == [anchor], "Changing the date window altered the shock classification")
    return len(days), matched


def compare_history(feature, summary, by_code, field_names, history):
    checked = 0
    unknown = 0
    for entry in summary["assets"]:
        asset, points = entry["asset"], entry["points"]
        code = asset["windCode"]
        params = {"batchId": summary["batchId"], "assetId": asset["assetId"], "measure": asset["measure"]}
        check(by_code[code]["assetId"] == asset["assetId"], "Wrong dim_asset mapping")
        rows = feature("history", {**params, "limit": len(points)})
        history.extend(rows)
        for source, row in zip(reversed(points), rows, strict=True):
            check(all(row[k] == v for k, v in params.items()), "History identity mismatch")
            check(row["windCode"] == code and row["unit"] == asset["unit"], "History unit mismatch")
            check(row["tradeDate"] == source["tradeDate"], "History date mismatch")
            check(Decimal(str(source["value"])) == Decimal(str(row["value"])), "History value mismatch")
            check(row["windowStatus"] == row["qualityStatus"], "Incorrect quality status")
            check(datetime.fromisoformat(row["writtenAt"]).tzinfo, "Missing storage timezone")
            check(0 <= row["sampleCount"] <= 20, "Invalid changes sample count")
            if row["sourceAvailableAt"] is None:
                check(row["availableAt"] is None, "An unavailable input cannot have a known availability")
            if row["availableAt"] is None:
                unknown += 1
            else:
                check(datetime.fromisoformat(row["availableAt"]).tzinfo, "Missing availability timezone")
            if row["state"] is not None:
                check(row["qualityStatus"] == "ok" and row["sampleCount"] == 20, "Invalid model window")
                check(row["modelFields"] == [field_names[k] for k in row["modelFeatures"]], "Model field mismatch")
                check(all(row[k] is not None for k in row["modelFields"]), "Missing model input")
                if "momentumScaled20" in row["modelFields"]:
                    sigma = max(row["volatility20"], 0.0001)
                    for field, value in (
                        ("momentumScaled20", row["momentum20"]),
                        ("downsideRatio20", row["downsideVolatility20"]),
                        ("macdScaledDif", row["macdDif"] / float(row["value"])),
                    ):
                        if field in row["modelFields"]:
                            check(math.isclose(row[field], value / sigma, abs_tol=1e-10), f"Bad input {field}")
            checked += 1
    return checked, unknown


def response_schemas():
    """Optional local check. No validation dependencies are needed by the startup container."""
    import yaml
    from jsonschema import Draft202012Validator, FormatChecker

    contract = Path(__file__).resolve().parents[1] / "docs" / "13-任务二特征查询接口.yaml"
    spec = yaml.safe_load(contract.read_text(encoding="utf8"))
    schemas = {}
    for name, entry in spec["paths"].items():
        schema = entry["get"]["responses"]["200"]["content"]["application/json"]["schema"]
        schema = {**schema, "components": spec["components"]}
        Draft202012Validator.check_schema(schema)
        schemas[name[1:]] = Draft202012Validator(schema, format_checker=FormatChecker())
    return schemas


def check_calm_review(test):
    if "calmReview" not in test:
        return  # Previously published discovery packages have no quiet-review artifact.
    review, onset = test["calmReview"], test["onsetStudy"]
    check(review["notificationsEnabled"] is False and review["dailyLimit"] == 1,
          "Review must be offline and bounded")
    check(review["quiet"] == onset["quiet"] and review["gap"] == onset["gap"], "Inconsistent review timing")
    for field in ("eligible", "outcomes"):
        check(0 <= review["calm"][field] <= review["low"][field] <= onset["combined"][field],
              "Inconsistent low-score sample")
    for key in ("onset", "risk", "joint"):
        row = review["queues"][key]
        check(row["hits"] + row["nonHits"] == row["reviewed"], "Incomplete review costs")
        check(0 <= row["calmBefore"] <= row["freshBefore"] <= row["missedSegmentsFound"]
              <= min(row["hits"], onset["episodes"] - onset["covered"]), "Invalid quiet coverage")
        check(row["neverWatched"] <= row["missedSegmentsFound"], "Invalid off-watch coverage")


def verify(port, username, password, require_research=False, *, internal=False, check_schema=False, precomputed=False):
    endpoint = "http://api-gateway:18080" if internal else f"http://127.0.0.1:{port}"
    client = build_opener(ProxyHandler({}))
    token = None
    schemas = response_schemas() if check_schema else {}
    validated = set()

    def query(path, params=None, *, status=200, payload=None):
        url = endpoint + path + ("?" + urlencode(params) if params else "")
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        request = Request(url, data=json.dumps(payload).encode() if payload else None, headers=headers)
        try:
            response = client.open(request, timeout=15)
        except HTTPError as error:
            if error.code == status:
                return None
            raise
        with response:
            check(response.status == status, f"Unexpected HTTP {response.status} for {path}")
            return json.load(response)

    def feature(name, *args, **kwargs):
        data = query("/api/features/v1/" + name, *args, **kwargs)
        validate_fields(data)
        if check_schema and data is not None:
            schemas[name].validate(data)
            validated.add(name)
        return data

    feature("latest", status=401)
    feature("shocks", status=401)
    token = query("/api/auth/login", payload={"username": username, "password": password})["accessToken"]
    datasets = {d["name"]: d["batchId"] for d in query("/api/data/datasets")}
    market = datasets["dwd_asset_daily"]
    assets = {r["windCode"]: r for r in query("/api/data/assets")}
    latest = feature("latest")
    stream = latest["assets"]
    by_code = {r["windCode"]: r for r in stream}
    check(assets and assets.keys() == by_code.keys() and len(stream) == len(assets), "Unexpected assets")
    check(latest["batchId"] == market and {r["batchId"] for r in stream} == {market}, "Market batch mismatch")
    for row in stream:
        asset = assets[row["windCode"]]
        check(isinstance(row["assetId"], str) and int(row["assetId"]) > 0, "String assetId required")
        check(all(row[k] == asset[k] for k in ("measure", "assetId", "unit")), "Wrong asset or measure")
    feature("health")
    catalog = feature("catalog")
    versions = {entry["versionId"] for entry in catalog}
    check(all(e["listingRevision"] >= 0 and bool(e["listingChangedAt"]) == (e["listingRevision"] > 0)
              for e in catalog), "Inconsistent listing history")
    field_names = {entry["definition"]["key"]: entry["apiField"] for entry in catalog}
    check(field_names["macd_dif"] == "macdDif", "Catalog does not describe HTTP fields")
    summary = query("/api/data/assets/summary")
    check(summary["batchId"] == market and len(summary["assets"]) == len(stream), "Inconsistent summary")
    sample = []
    checked, unknown = compare_history(feature, summary, by_code, field_names, sample)
    current = next(row for row in stream if row["windCode"] == "000300.SH")
    params = {"batchId": market, "windCode": current["windCode"], "measure": current["measure"]}
    for field in ("indicatorVersion", "featureVersion", "eventVersion"):
        check(current[field] in versions, "Unknown " + field)
    daily = feature("history", {**params, "limit": 120})
    check(daily[0]["tradeDate"] == current["tradeDate"] and len(daily) == 120, "Latest / history mismatch")
    both = {**params, "assetId": current["assetId"]}
    exact = feature("history", {**both, "tradeDate": daily[1]["tradeDate"]})
    check(exact == daily[1:2], "Dual identifier or tradeDate mismatch")
    span = {"batchId": market, "from": daily[1]["tradeDate"], "to": current["tradeDate"]}
    states = feature("states", span)
    check(len({(r["tradeDate"], r["assetId"]) for r in states}) == len(states), "Duplicate heatmap point")
    for r in states:
        check(r["batchId"] == market and span["from"] <= r["tradeDate"] <= span["to"]
              and assets[r["windCode"]]["assetId"] == r["assetId"]
              and assets[r["windCode"]]["measure"] == r["measure"], "Wrong heatmap identity or date")
    check([(r["tradeDate"], r["stateName"]) for r in states if r["assetId"] == current["assetId"]]
          == [(r["tradeDate"], r["stateName"]) for r in reversed(daily[:2])], "Heatmap / history mismatch")
    too_early = (date.fromisoformat(span["to"]) - timedelta(days=60)).isoformat()
    feature("states", {**span, "from": too_early}, status=400)
    older = feature("history", {**both, "before": daily[0]["tradeDate"], "limit": 1})
    check(older == exact, "History cursor must exclude the boundary")
    other = next(r for r in stream if r["assetId"] != current["assetId"])
    feature("history", {**both, "assetId": other["assetId"]}, status=400)
    feature("history", {**both, "measure": "yield"}, status=400)
    feature("history", {**both, "assetId": str(2**64)}, status=400)
    feature("history", {**both, "assetId": "0"}, status=400)
    feature("history", {**both, "before": daily[0]["tradeDate"], "tradeDate": daily[1]["tradeDate"]}, status=400)
    feature("events", {"batchId": market, "asset": current["windCode"]}, status=400)
    stale = ("0" if market[0] != "0" else "1") + market[1:]
    feature("states", {**span, "batchId": stale}, status=409)
    shock_days, shock_matches = verify_shocks(feature, assets, market, current["tradeDate"], stale, sample)
    for path in ("latest", "groups", "events", "history", "alerts", "importance"):
        feature(path, {**(both if path in ("history", "alerts") else {}), "batchId": stale}, status=409)
    days = [date.fromisoformat(r["tradeDate"]) for r in daily]
    friday = next(day for day in days[2:] if day.weekday() == 4)
    sunday = (friday + timedelta(days=2)).isoformat()
    check(not feature("history", {**params, "tradeDate": sunday}), "Unexpected prior close on Sunday")
    initial_date = assets[current["windCode"]]["startDate"]
    first_quote = feature("history", {**both, "tradeDate": initial_date})
    check(len(first_quote) == 1 and first_quote[0]["sampleCount"] == 0, "Bad first observation")
    check(first_quote[0]["qualityStatus"] == "warmup" and first_quote[0]["state"] is None, "Missing warmup")
    check(first_quote[0]["macdDif"] is None, "Unexpected MACD on first observation")
    initial = feature("states", {"batchId": market, "from": initial_date, "to": initial_date})
    check(any(r["assetId"] == current["assetId"] and r["stateName"] is None for r in initial),
          "Heatmap must preserve unclassified warmup observations")
    for row in daily:
        check(
            math.isclose(row["macdHist2x"], 2 * (row["macdDif"] - row["macdDea"]), abs_tol=1e-10),
            "Wrong MACD multiplier",
        )
        if row["state"] is not None:
            check(
                math.isclose(sum(row["featureContributions"]), row["distanceMarginSq"], abs_tol=1e-9),
                "Contributions do not explain the margin",
            )
    ranking = feature("importance", {"batchId": market})
    check(ranking, "No global explanation for the historical run")
    for version in {r["featureVersion"] for r in ranking}:
        items = [r for r in ranking if r["featureVersion"] == version]
        weights = [r["importanceShare"] for r in items]
        check(version in versions and all(r["featureKey"] in field_names for r in items), "Unlisted key")
        check(weights == sorted(weights, reverse=True) and math.isclose(sum(weights), 1), "Bad contribution shares")
        check(all(r["batchId"] == market and r["sampleCount"] >= r["assetCount"] for r in items), "Bad scope")
    cutoff = min(r["firstTradeDate"] for r in ranking)
    first_day = feature("importance", {"batchId": market, "asOf": cutoff})
    check(first_day and all(r["lastTradeDate"] == cutoff for r in first_day), "Look-ahead in importance")
    prior = (date.fromisoformat(cutoff) - timedelta(days=1)).isoformat()
    check(not feature("importance", {"batchId": market, "asOf": prior}), "Unexpected training contributions")
    feature("importance", {"batchId": market, "asOf": "2300-01-01"}, status=400)
    groups = feature("groups", {"batchId": market, "limit": 20})
    check(groups and groups[0]["groupVersion"] in versions, "No registered market groups")
    check(
        any(r["turnoverBatchId"] == datasets["dwd_indicator_value"] for r in groups), "Indicator mismatch"
    )
    older = feature("groups", {"batchId": market, "before": groups[0]["tradeDate"], "limit": 1})
    check(older[0] == groups[1], "Group cursor mismatch")
    exact_group = feature("groups", {"batchId": market, "tradeDate": groups[1]["tradeDate"]})
    check(exact_group == groups[1:2], "Group date mismatch")
    # Turnover may continue beyond the last equity trading day.
    equity_cutoff = date.fromisoformat(current["tradeDate"]) + timedelta(days=1)
    equity_params = {"batchId": market, "limit": 20, "before": equity_cutoff.isoformat()}
    equity_groups = feature("groups", equity_params)
    check(any(r["meanCorrelation60"] is not None for r in equity_groups), "No correlation matrix")
    expanded = feature("groups", {**equity_params, "votes": "true"})
    check(len(expanded) == len(equity_groups), "Equity comparison page mismatch")
    comparable = 0
    for row, original in zip(expanded, equity_groups, strict=True):
        votes = row.pop("equityVotes")
        check(original == row, "Group projection changed unrelated fields")
        check([m["windCode"] for m in votes["members"]] == row["equityCodes"], "Unexpected vote order")
        ids = [assets[c]["assetId"] for c in row["equityCodes"]]
        check(row["equityAssetIds"] == ids == [m["assetId"] for m in votes["members"]], "Vote ID mismatch")
        if votes["modelLabel"] and votes["referenceLabel"]:
            comparable += 1
            if "momentum_scaled_20" in (current.get("modelFeatures") or []):
                check(votes["contextVersion"] == "guoyuan-equity-context-v1", "Missing context version")
                check(votes["contextReason"] in ("two_votes", "risk_on", "unchanged", "incomplete"),
                      "Unknown confirmation reason")
                changed = votes["contextReason"] in ("two_votes", "risk_on")
                if changed:
                    check(votes["modelLabel"] == "震荡／分化" and votes["contextLabel"] == "偏多"
                          and min(votes["strongRsiCount"], votes["positiveMomentumCount"]) >= 3,
                          "Invalid breadth confirmation")
                else:
                    check(votes["modelLabel"] == votes["contextLabel"], "Unexpected change of vote")
    check(comparable, "No comparable equity votes")
    for scope in ({"batchId": market}, {"batchId": market, "windCode": current["windCode"]}):
        events = feature("events", {**scope, "limit": 2})
        days = sorted({r["tradeDate"] for r in events})
        check(len(days) == 2 and len({r["eventId"] for r in events}) == len(events), "Event page mismatch")
        first = feature("events", {**scope, "limit": 1, "before": days[-1]})
        check([r for r in events if r["tradeDate"] == days[0]] == first, "Partial event date")
        check(feature("events", {**scope, "tradeDate": days[0]}) == first, "Event date mismatch")
        check(all(r["assetId"] == assets[r["windCode"]]["assetId"] for r in events), "Event ID mismatch")
    feature("events", {"batchId": market, "limit": 101}, status=400)
    feature("events", {"batchId": market, "eventType": "unknown"}, status=400)
    compound = feature("events", {"batchId": market, "eventType": "shock_then_switch", "limit": 10})
    for row in compound:
        check("shock_then_switch" in row["eventTypes"] and row["cepVerified"] is True, "Unverified CEP")
        check(0 < row["cepGap"] <= row["eventHorizon"] and row["cepStart"] < row["tradeDate"], "Bad gap")
    if len({row["tradeDate"] for row in compound}) == 10:
        earlier = feature("events", {"batchId": market, "eventType": "shock_then_switch",
                                     "limit": 1, "before": compound[-1]["tradeDate"]})
        check(all(row["tradeDate"] < compound[-1]["tradeDate"] for row in earlier), "CEP page overlap")
    feature("groups", {"batchId": "invalid"}, status=400)
    risk = feature("alerts", params)
    if precomputed:
        check(not risk["status"]["consuming"] and not risk["status"]["publishing"], "Historical alerts must be paused")
    else:
        check(risk["status"]["consuming"], "Alert consumer offline")
    for rows in risk["history"].values():
        for row in rows:
            check(assets[row["windCode"]]["assetId"] == row["assetId"], "Alert ID mismatch")
            if "lowOnset" in row:
                check(not row["calmLowOnset"] or row["lowOnset"], "Calm subset outside low-onset cohort")
                check(not row["lowOnset"] or (
                    row.get("onsetScore") is not None and not row["onsetAlert"]
                ), "Low-onset sample already alerted or missing score")
            if "watchThreshold" in row and "watchEntry" in row:
                check(row["watchEntry"] == (row.get("previousScore", 1) <= row["watchThreshold"] < row["score"]),
                      "Unexpected watch entry")
            if risk["status"].get("profile") in ("persistent", "discovery") and "crossing" in row:
                primary = row["crossing"] or row["newShock"]
                causes = int(primary) + int(row["persistentReminder"]) + int(row.get("onsetAlert", False))
                check(int(bool(row["eventId"])) == causes, "Missing or duplicate alert cause")
                check(0 <= row["cooldownRemaining"] < row["reminderGap"], "Invalid reminder cooldown")
                if risk["status"]["profile"] == "discovery":
                    check(0 <= row["onsetRemaining"] < row["onsetGap"], "Invalid onset cooldown")
                    check(not row["onsetAlert"] or row["onsetReady"] and row["onsetScore"] > row["onsetThreshold"],
                          "Invalid onset trigger")
    report = feature("research", {"batchId": market})
    if require_research:
        check(report["available"] and report["batchId"] == market, "Research unavailable")
        check_calm_review(report["alerts"]["test"])
        if not precomputed and risk["status"].get("profile") in ("persistent", "discovery"):
            alerts = report["alerts"]
            check(alerts["persistentEnabled"] and alerts["selected"], "Missing frozen reminder settings")
            study = alerts["test"]["coverageStudy"]["reminders"]
            check(study["before"] + study["newEpisodes"] == study["after"], "Invalid reminder coverage")
            if risk["status"]["profile"] == "discovery":
                onset = alerts["test"]["onsetStudy"]
                check(onset["persistent"] == alerts["test"]["proposed"], "Wrong discovery benchmark")
                check(onset["covered"] == study["after"] + onset["added"], "Wrong discovery coverage")
                check(onset["calmBefore"] <= onset["freshBefore"] <= onset["before"] <= onset["added"],
                      "Wrong onset timing")
                check(sum(onset["missed"].values()) + onset["covered"] == onset["episodes"], "Missed risk counts")
                check(all(r["onsetThreshold"] == onset["threshold"] for r in risk["history"]["latest"]),
                      "Wrong onset threshold")
            for row in risk["history"]["latest"]:
                check(row["reminderGap"] == alerts["selected"]["gap"]
                      and row["reminderThreshold"] == alerts["selected"]["threshold"], "Alert rule mismatch")
        feature("research", {"batchId": stale}, status=409)
    if check_schema:
        check(validated == schemas.keys(), "Incomplete OpenAPI response validation")
    return {
        **({"validated_schemas": sorted(validated)} if check_schema else {}),
        "assets": len(assets),
        "history_points_matched": checked,
        "heatmap_points_checked": len(states),
        "shock_days_checked": shock_days,
        "shock_history_points_matched": shock_matches,
        "availability_unknown_in_sample": unknown,
        "batch_id": market,
        "batch_conflict": 409,
        "exact_nontrading_day_empty": sunday,
        "first_warmup_date": initial_date,
        "rows": sum(int(r["observations"]) for r in stream),
        "catalog": len(catalog),
        "importance_fields": len(ranking),
        "cep_page_verified": len(compound),
        "versions": len(versions),
        "source": latest["source"],
        "unauthenticated": 401,
        "matching_packages": True,
        "alerts": risk["status"]["totals"],
        "research": report["available"],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=80)
    parser.add_argument("--check-schema", action="store_true", help="Validate live responses with PyYAML and jsonschema")
    parser.add_argument("--precomputed", action="store_true", help="Expect the snapshot workbench with alerts paused")
    args = parser.parse_args()
    print(
        json.dumps(
            verify(
                args.port,
                os.environ["GUOYUAN_AUTH_ADMIN_USERNAME"],
                os.environ["GUOYUAN_AUTH_ADMIN_PASSWORD"],
                check_schema=args.check_schema,
                precomputed=args.precomputed,
            ),
            indent=2,
        )
    )
