"""Container entry point for reproducible, read-only workbench load tests."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import csv
from datetime import date, timedelta
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen


def request(base, path, token=None, payload=None):
    headers = {"Accept": "application/json"}
    if token is not None:
        headers["Authorization"] = "Bearer " + token
    if payload is not None:
        headers["Content-Type"] = "application/json"
    req = Request(base + path, headers=headers, data=None if payload is None else json.dumps(payload).encode())
    try:
        with urlopen(req, timeout=30) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        # Some gateway security responses need only a status and have no JSON body.
        body = error.read()
        try:
            return error.code, json.loads(body)
        except (ValueError, UnicodeDecodeError):
            return error.code, None


def get(base, path, token=None, payload=None):
    status, body = request(base, path, token, payload)
    if status != 200:
        raise RuntimeError(f"Discovery failed: {path} HTTP {status}")
    return body


def credentials():
    return {"username": os.environ.get("GUOYUAN_AUTH_ADMIN_USERNAME", "admin"),
            "password": os.environ["GUOYUAN_AUTH_ADMIN_PASSWORD"]}


def login(base):
    return get(base, "/api/auth/login", payload=credentials())["accessToken"]


def burst(base, path, clients, payload=None):
    barrier = threading.Barrier(clients)

    def call():
        barrier.wait(timeout=15)
        status, body = request(base, path, payload=payload)
        return status, status == 429 and body != {"message": "Too many requests"}

    with ThreadPoolExecutor(max_workers=clients) as executor:
        futures = [executor.submit(call) for _ in range(clients)]
        replies = [future.result() for future in futures]
    time.sleep(2)
    return {"clients": clients, "status": dict(Counter(status for status, _ in replies)),
            "unexpected_429_body": sum(bad for _, bad in replies),
            "recovery": request(base, path, payload=payload)[0]}


def params(path, **values):
    return path + "?" + urlencode(values)


def discover(base, token, sources_every=1):
    datasets = {d["name"]: d["batchId"] for d in get(base, "/api/data/datasets", token)}
    batch = datasets["dwd_asset_daily"]
    assets = get(base, "/api/data/assets", token)
    indicators = [i for i in get(base, "/api/data/indicators", token) if i.get("coverage")]
    calendar = get(base, "/api/data/calendar", token)
    content = get(base, "/api/data/content?limit=20", token)["items"]
    if not assets or not indicators or not calendar.get("date"):
        raise RuntimeError("Full historical workbench is required")
    rows = []
    for index, asset in enumerate(assets):
        end = date.fromisoformat(asset["endDate"]) + timedelta(days=1)
        start = max(date.fromisoformat(asset["startDate"]), end - timedelta(days=90))
        indicator = indicators[index % len(indicators)]
        coverage = indicator["coverage"]
        indicator_end = date.fromisoformat(coverage["endDate"]) + timedelta(days=1)
        indicator_start = max(date.fromisoformat(coverage["startDate"]), indicator_end - timedelta(days=365))
        identity = dict(batchId=batch, assetId=asset["assetId"], windCode=asset["windCode"], measure=asset["measure"])
        dates = {"from": str(end - timedelta(days=7)), "to": str(end)}
        paths = {
            "assets": "/api/data/assets",
            "summary": "/api/data/assets/summary",
            "daily": params(f"/api/data/assets/{asset['assetId']}/daily", batchId=batch, **{"from": start, "to": end}),
            "indicators": "/api/data/indicators",
            "observations": params(f"/api/data/indicators/{indicator['indicatorId']}/observations", **{"from": indicator_start, "to": indicator_end}),
            "calendar": params("/api/data/calendar", date=calendar["date"]),
            "sources": "/api/data/sources",
            "latest": params("/api/features/v1/latest", batchId=batch),
            "history": params("/api/features/v1/history", **identity, limit=20),
            "states": params("/api/features/v1/states", batchId=batch, **dates),
            "shocks": params("/api/features/v1/shocks", batchId=batch, **dates),
            "groups": params("/api/features/v1/groups", batchId=batch, limit=10),
            "catalog": "/api/features/v1/catalog",
            "alerts": params("/api/features/v1/alerts", **identity, limit=10),
            "importance": params("/api/features/v1/importance", batchId=batch),
        }
        if index % sources_every:
            paths.pop("sources")
        if content:
            day = date.fromisoformat(content[index % len(content)]["contentDate"])
            paths["content"] = params("/api/data/content", **{"from": day, "to": day + timedelta(days=1)}, limit=20)
        rows.extend((label, "GET", path, "") for label, path in paths.items())
        payload = {"query": "query($id: ID!, $from: String!, $to: String!, $batch: ID!) { dailyPrices(assetId:$id,from:$from,to:$to,batchId:$batch) { assetId batchId points { tradeDate value } } }",
                   "variables": {"id": asset["assetId"], "from": str(start), "to": str(end), "batch": batch}}
        rows.append(("graphql", "POST", "/api/data/graphql", json.dumps(payload, separators=(",", ":"))))
    return rows, {"batchId": batch, "assets": len(assets), "asset_classes": dict(Counter(a["assetClass"] for a in assets)),
                  "indicators": len(indicators), "content": bool(content), "requests": len(rows),
                  "sources_every": sources_every}


def percentile(sorted_values, p):
    return sorted_values[math.ceil(len(sorted_values) * p) - 1]


def summarize(samples, seconds=None):
    elapsed = sorted(int(row["elapsed"]) for row in samples)
    if not elapsed:
        return None
    counts = Counter(row["responseCode"] for row in samples)
    errors = sum(row["success"] != "true" for row in samples)
    duration = seconds or (max(int(r["timeStamp"]) + int(r["elapsed"]) for r in samples) - min(int(r["timeStamp"]) for r in samples)) / 1000
    return {"samples": len(samples), "qps": round(len(samples) / max(duration, .001), 3),
            "errors": errors, "error_pct": round(100 * errors / len(samples), 4), "status": counts,
            "p50_ms": percentile(elapsed, .5), "p90_ms": percentile(elapsed, .9),
            "p95_ms": percentile(elapsed, .95), "p99_ms": percentile(elapsed, .99), "max_ms": max(elapsed),
            "at_least_50ms": sum(t >= 50 for t in elapsed),
            "unexpected_429_body": sum(r.get("failureMessage") == "Unexpected 429 body" for r in samples),
            "max_threads": max(int(r["allThreads"]) for r in samples)}


def breakdown(samples, seconds=None):
    by_label = defaultdict(list)
    for row in samples:
        by_label[row["label"]].append(row)
    return {"total": summarize(samples, seconds), "endpoints": {k: summarize(v, seconds) for k, v in sorted(by_label.items())}}


# Counter rates use a 30-second window and 10-second scrape interval. Missing series remain empty.
HTTP = "http_server_requests_seconds"
GATEWAY = "spring_cloud_gateway_requests_seconds"
QUERIES = {
    "http_qps": f"sum by (service) (rate({HTTP}_count[30s]))",
    "http_mean_ms": f"1000 * sum by (service) (rate({HTTP}_sum[30s])) / sum by (service) (rate({HTTP}_count[30s]))",
    "http_p95_ms": f"1000 * histogram_quantile(0.95, sum by (service,le) (rate({HTTP}_bucket[30s])))",
    "http_5xx_qps": f'sum by (service) (rate({HTTP}_count{{status=~"5.."}}[30s])) or on(service) (0 * sum by (service) (rate({HTTP}_count[30s])))',
    "http_error_pct": f'100 * (sum by (service) (rate({HTTP}_count{{status=~"[45].."}}[30s])) or on(service) (0 * sum by (service) (rate({HTTP}_count[30s])))) / sum by (service) (rate({HTTP}_count[30s]))',
    "gateway_qps": f"sum by (routeId) (rate({GATEWAY}_count[30s]))",
    "gateway_mean_ms": f"1000 * sum by (routeId) (rate({GATEWAY}_sum[30s])) / sum by (routeId) (rate({GATEWAY}_count[30s]))",
    "gateway_p95_ms": f"1000 * histogram_quantile(0.95, sum by (routeId,le) (rate({GATEWAY}_bucket[30s])))",
    "gateway_5xx_qps": f'sum by (routeId) (rate({GATEWAY}_count{{httpStatusCode=~"5.."}}[30s])) or on(routeId) (0 * sum by (routeId) (rate({GATEWAY}_count[30s])))',
    "gateway_error_pct": f'100 * (sum by (routeId) (rate({GATEWAY}_count{{httpStatusCode=~"[45].."}}[30s])) or on(routeId) (0 * sum by (routeId) (rate({GATEWAY}_count[30s])))) / sum by (routeId) (rate({GATEWAY}_count[30s]))',
    "cpu_pct": "100 * process_cpu_usage",
    "heap_mib": 'sum by (service) (jvm_memory_used_bytes{area="heap"}) / 1048576',
    "hikari_pct": "100 * hikaricp_connections_active / hikaricp_connections_max",
    "hikari_pending": "hikaricp_connections_pending",
    "gc_max_ms": "1000 * jvm_gc_pause_seconds_max",
    "gc_pause_ms_per_second": "1000 * sum by (service) (rate(jvm_gc_pause_seconds_sum[30s]))",
    "up": "up",
}


def monitor(args, begin, end):
    values = {}
    for name, query in QUERIES.items():
        path = params("/api/v1/query_range", query=query, start=begin, end=end, step=10)
        values[name] = get(args.prometheus, path)["data"]["result"]
    result = {"start": begin, "end": end, "series": values}
    if args.grafana:
        dashboard = get(args.grafana, "/api/dashboards/uid/guoyuan")["dashboard"]
        result["grafana"] = {"health": get(args.grafana, "/api/health"), "dashboard": {
            "uid": dashboard["uid"], "title": dashboard["title"], "panels": len(dashboard["panels"])}}
    return result


def run(args, name, rows, token, threads, duration, ramp, think, loops=-1):
    dest = args.output / name
    dest.mkdir(parents=True, exist_ok=False)
    target = urlsplit(args.target)
    with tempfile.TemporaryDirectory() as temp:
        requests = Path(temp) / "requests.csv"
        with requests.open("w", newline="", encoding="utf8") as stream:
            csv.writer(stream).writerows(rows)
        options = dict(host=target.hostname, protocol=target.scheme, port=target.port or (443 if target.scheme == "https" else 80),
                       requests=requests, threads=threads, duration=duration, ramp=ramp, think=think, loops=loops)
        command = ["jmeter", "-n", "-t", "/load/platform.jmx", "-l", str(dest / "results.jtl"),
                   "-j", str(dest / "jmeter.log"), "-e", "-o", str(dest / "html"),
                   f"-Jjmeter.reportgenerator.temp_dir={temp}/report-temp", "-Jjmeter.save.saveservice.url=false", "-Jjmeter.save.saveservice.assertion_results_failure_message=true",
                   "-Jjmeter.save.saveservice.response_data=false", "-Jjmeter.save.saveservice.requestHeaders=false",
                   "-Jjmeter.save.saveservice.samplerData=false", "-Jjmeter.save.saveservice.responseHeaders=false",
                   "-Jjmeter.save.saveservice.bytes=true", "-Jjmeter.save.saveservice.thread_counts=true"]
        command.extend(f"-J{k}={v}" for k, v in options.items())
        subprocess.run(command, env=dict(os.environ, LOAD_JWT=token), check=True)
    with (dest / "results.jtl").open(newline="") as stream:
        samples = list(csv.DictReader(stream))
    if not samples or not (dest / "html/index.html").is_file():
        raise RuntimeError(f"No samples or dashboard for {name}")
    first = min(int(r["timeStamp"]) for r in samples)
    last = max(int(r["timeStamp"]) + int(r["elapsed"]) for r in samples)
    steady = [r for r in samples if int(r["timeStamp"]) >= first + ramp * 1000]
    result = {"config": {"threads": threads, "duration_s": duration, "ramp_s": ramp, "think_ms": think, "loops": loops},
              "all": breakdown(samples), "steady": breakdown(steady, max((last - first) / 1000 - ramp, .001))}
    (dest / "summary.json").write_text(json.dumps(result, indent=2))
    print(name, result["steady"]["total"] or result["all"]["total"], flush=True)
    (dest / "prometheus.json").write_text(json.dumps(monitor(args, first / 1000, last / 1000), indent=2))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", default="http://api-gateway:18080")
    parser.add_argument("--prometheus", default="http://prometheus:9090")
    parser.add_argument("--grafana", help="Optional Grafana server URL")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--scenario", choices=["mixed", "stairs", "sentinel", "cold"], default="mixed")
    parser.add_argument("--threads", type=int, default=150)
    parser.add_argument("--duration", type=int, default=90)
    parser.add_argument("--ramp", type=int, default=10)
    parser.add_argument("--think", type=int, default=1500)
    parser.add_argument("--sources-every", type=int, default=1,
                        help="Include the source catalog once per N rotating asset cycles (default: equal mix)")
    args = parser.parse_args()
    if args.threads < 1 or args.ramp < 0 or args.duration <= args.ramp or args.think < 0 or args.sources_every < 1:
        parser.error("Use positive threads, duration > ramp and nonnegative think time")
    args.output.mkdir(parents=True, exist_ok=True)
    token = login(args.target)
    if args.scenario == "sentinel":
        path = "/api/data/assets"
        security = {"missing": request(args.target, path)[0], "invalid": request(args.target, path, "invalid")[0]}
        run(args, "sentinel", [("assets", "GET", path, "")], token, args.threads, args.duration, args.ramp, 0)
        time.sleep(2)
        security["recovery"] = request(args.target, path, token)[0]
        security["login_burst"] = burst(args.target, "/api/auth/login", 30, credentials())
        security["auth_burst"] = burst(args.target, "/api/auth/jwks", 80)
        (args.output / "security.json").write_text(json.dumps(security, indent=2))
        print(security, flush=True)
        return
    rows, discovery = discover(args.target, token, args.sources_every)
    (args.output / "discovery.json").write_text(json.dumps(discovery, indent=2))
    if args.scenario == "cold":
        first_cycle = len({row[0] for row in rows})
        run(args, "cold", rows[:first_cycle], token, 1, args.duration, 0, 0, first_cycle)
    elif args.scenario == "stairs":
        for threads in (50, 100, 150, 200):
            token = login(args.target)
            run(args, f"stairs-{threads}", rows, token, threads, args.duration, args.ramp, args.think)
    else:
        run(args, f"mixed-{args.threads}", rows, token, args.threads, args.duration, args.ramp, args.think)


if __name__ == "__main__":
    main()
