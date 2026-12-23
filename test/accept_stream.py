"""Live acceptance. Run in the repository root against one isolated Compose project."""

import argparse
import json
import re
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener


def check(ok, message):
    if not ok:
        raise AssertionError(message)


def compose(service, *command):
    raw = subprocess.check_output(
        ["docker", "compose", "-f", "docker-compose.stream.yml", "exec", "-T", service, *command], timeout=40
    )
    return raw.decode("utf-8").strip()


def kafka_end():
    status = compose(
        "kafka",
        "/opt/kafka/bin/kafka-get-offsets.sh",
        "--bootstrap-server",
        "kafka:9092",
        "--topic",
        "guoyuan.market.replay.v1",
    )
    match = re.search(r"guoyuan\.market\.replay\.v1:0:(\d+)$", status)
    check(match, "Missing Kafka topic or unexpected partitions")
    return int(match[1])


def run(args):
    http = build_opener(ProxyHandler({}))
    root = f"http://127.0.0.1:{args.port}/api/stream/"

    def api(path):
        with http.open(root + path, timeout=10) as response:
            return json.load(response)

    deadline = time.monotonic() + args.wait
    reason = "no response"
    while time.monotonic() < deadline:
        try:
            health = api("health")
            latest = api("latest")
            assets = latest["assets"]
            k, f = health["kafka"], health["flink"]
            rows = sum(int(row["observations"]) for row in assets)
            check(k["reachable"] and k["end"] and k["end"] == k["committed"], f"Kafka offsets {k}")
            check(f["state"] == "RUNNING" and f["checkpoints"] > 0, f"Flink status {f}")
            check(health["clickhouse"] and health["redis"] and latest["source"] == "redis", "Cache not ready")
            check(rows == args.rows and len(assets) == args.assets, f"Expected {args.rows} rows, got {rows}")
            # Health refreshes every five seconds, independently of the faster Redis snapshot.
            # An old end == committed pair is insufficient during incremental publishes.
            end = kafka_end()
            check(end == k["end"], f"Waiting for broker position {end}, last health sample {k}")
            break
        except (OSError, ValueError, AssertionError) as e:
            reason = str(e)
            time.sleep(2)
    else:
        raise RuntimeError(f"Not ready after {args.wait}s: {reason}")

    query = """SELECT count(), uniqExact(tuple(batch_id,wind_code,measure,trade_date)),
                      countIf(state IS NOT NULL), (SELECT count() FROM guoyuan.late FINAL)
               FROM guoyuan.daily FINAL FORMAT TabSeparated"""
    totals = compose("clickhouse", "clickhouse-client", "--query", query)
    count, unique, states, late = map(int, totals.split())
    check(count == rows == unique, f"Wrong or duplicate business keys {count} / {unique}")
    check(states == args.states, f"Expected {args.states} states, got {states}")
    if args.late is not None:
        check(late == args.late, f"Expected {args.late} late records, got {late}")
    cache = compose(
        "redis", "sh", "-ec", "REDISCLI_AUTH=$(cat /read/redis) redis-cli --raw GET guoyuan:replay:daily:v1"
    )
    check(json.loads(cache) == assets, "Redis and HTTP snapshots differ")
    for row in assets:
        params = {"batch": row["batch_id"], "asset": row["wind_code"], "measure": row["measure"], "limit": 2}
        daily = api("history?" + urlencode(params))
        check(len(daily) == min(2, int(row["observations"])), "Short history")
        check(
            all(row.get(key) == val for key, val in daily[0].items()), f"Cache stale for {row['wind_code']}"
        )
        if len(daily) > 1:
            check(daily[0]["trade_date"] > daily[1]["trade_date"], "Unsorted days")
            older = api("history?" + urlencode({**params, "before": daily[0]["trade_date"]}))
            check(older[0] == daily[1], "Date cursor mismatch")
    for invalid in [{"limit": 601}, {"asset": "A' OR 1"}, {"batch": "missing"}]:
        try:
            api("history?" + urlencode({**params, **invalid}))
        except HTTPError as err:
            check(err.code == 400, f"Expected 400, got {err.code}")
        else:
            raise AssertionError("Accepted invalid input")
    check(kafka_end() == end, "Data changed during verification. Wait for the publisher to finish.")
    print(
        json.dumps(
            {
                "assets": len(assets),
                "rows": rows,
                "unique": unique,
                "states": states,
                "late": late,
                "source": latest["source"],
                "health": health,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--assets", type=int, default=4)
    parser.add_argument("--rows", type=int, default=320)
    parser.add_argument("--states", type=int, default=240)
    parser.add_argument("--late", type=int)
    parser.add_argument("--wait", type=int, default=180)
    run(parser.parse_args())
