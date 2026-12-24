# /// script
# requires-python = ">=3.12"
# dependencies = ["websocket-client==1.8.0"]
# ///
"""Once per fresh profiled replay. No market data, credentials or event payloads in the report."""

import argparse
import json
import os
import re
import statistics
import subprocess
import time
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


def summary(values):
    times = sorted(values)
    n = len(times)
    if not n:
        return None
    return {
        "samples": n,
        "p50_ms": statistics.median(times),
        "p95_ms": times[(95 * n - 1) // 100],
        "p99_ms": times[(99 * n - 1) // 100],
        "max_ms": times[-1],
        "negative": sum(t < 0 for t in times),
    }


def require(ok, why):
    if not ok:
        raise RuntimeError(why)


def wait_for_replay(read_health, timeout=90):
    """Compose readiness can precede the first Kafka probe or completed Flink checkpoint."""
    deadline = time.monotonic() + timeout
    while True:
        try:
            health = read_health()
        except OSError:
            health = {}
        broker = health.get("kafka", {})
        job = health.get("flink", {})
        require(broker.get("end") in (None, 0), "Refuse to benchmark a nonempty Kafka topic")
        if (broker.get("reachable") and broker.get("end") == 0
                and job.get("state") == "RUNNING" and job.get("checkpoints", 0) > 0):
            return
        if time.monotonic() >= deadline:
            raise RuntimeError("Timed out waiting for Kafka and the first Flink checkpoint")
        time.sleep(1)


def run(args):
    import websocket

    require(re.fullmatch("[a-z0-9][a-z0-9_-]+", args.project), "Specify a local stream project")
    require(not args.output.exists(), "Choose an unused result path")
    os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
    cmd = [
        "docker",
        "compose",
        "-p",
        args.project,
        "--env-file",
        str(args.env_file),
        "-f",
        "docker-compose.stream.yml",
    ]

    if args.compose_override:
        cmd.extend(["-f", str(args.compose_override)])

    def docker(*parts):
        return subprocess.check_output(cmd + list(parts), encoding="utf8", timeout=120).strip()

    def sql(statement):
        return docker("exec", "-T", "clickhouse", "clickhouse-client", "--query", statement)

    def clock_bound():
        host = time.time_ns() / 1e6
        linux = float(sql("SELECT toUnixTimestamp64Milli(now64(3))"))
        end = time.time_ns() / 1e6
        return {
            "host_minus_docker_ms": round((host + end) / 2 - linux, 2),
            "uncertainty_ms": round((end - host) / 2 + 1, 2),
        }

    base = docker("port", "dashboard", "8080")
    require(re.fullmatch("127[.]0[.]0[.]1:[0-9]+", base), "Loopback dashboard required")
    opener = build_opener(ProxyHandler({}))

    def read_health():
        with opener.open("http://" + base + "/api/stream/health", timeout=6) as response:
            return json.load(response)

    wait_for_replay(read_health)
    require(sql("SELECT count() FROM guoyuan.daily") == "0", "Refuse to benchmark a nonempty project")
    require(
        docker("exec", "-T", "taskmanager", "printenv", "PROFILE_FEATURES") == "true",
        "Start with PROFILE_FEATURES=true",
    )
    before = min((clock_bound() for _ in range(3)), key=lambda b: b["uncertainty_ms"])
    stream = websocket.create_connection(
        "ws://" + base + "/ws/market", timeout=3, http_no_proxy=["127.0.0.1"]
    )
    require(json.loads(stream.recv())["type"] == "ready", "Missing ready event")
    samples, updates = {}, []
    publisher = subprocess.Popen(cmd + ["run", "--no-deps", "--rm", "replay"])
    start = time.monotonic()
    try:
        while time.monotonic() - start < args.timeout:
            if publisher.poll() not in (None, 0):
                raise RuntimeError("Publisher failed")
            try:
                message = stream.recv()
            except websocket.WebSocketTimeoutException:
                continue
            now = time.time_ns() / 1e6
            payload = json.loads(message)
            if payload["type"] != "snapshot":
                continue
            total = sum(int(r["observations"]) for r in payload["assets"])
            updates.append(total)
            for row in payload["assets"]:
                if row.get("producer_ms") is not None:
                    samples.setdefault(row["kafka_offset"], now - int(row["producer_ms"]))
            if total >= args.rows:
                break
    finally:
        stream.close()
        status = publisher.wait(timeout=args.timeout)
    require(status == 0 and updates and updates[-1] == args.rows, "Incomplete WebSocket snapshot")
    after = min((clock_bound() for _ in range(3)), key=lambda b: b["uncertainty_ms"])
    lines = sql("""
        SELECT producer_ms, toUnixTimestamp64Milli(written_at), feature_calc_ns,
               ifNull(state_inference_ns, 0), isNotNull(state)
        FROM guoyuan.daily FINAL FORMAT TSV
    """)
    rows = [tuple(map(int, line.split())) for line in lines.splitlines()]
    require(len(rows) == args.rows and all(r[0] > 0 and r[2] >= 0 for r in rows), "Missing measurements")
    duration = max(r[1] for r in rows) - min(r[0] for r in rows)
    require(duration > 0 and samples, "Missing timestamps")
    result = {
        "source_rows": len(rows),
        "elapsed_ms": duration,
        "rows_per_second": round(len(rows) * 1000 / duration, 2),
        "kafka_create_to_clickhouse": summary(written - created for created, written, *_ in rows),
        "single_asset_feature_compute": summary(r[2] / 1e6 for r in rows),
        "model_apply": summary(r[3] / 1e6 for r in rows if r[4]),
        "kafka_create_to_state_write": summary(r[1] - r[0] for r in rows if r[4]),
        "kafka_create_to_ws_snapshot_sample": summary(samples.values()),
        "ws_snapshots": len(updates),
        "clock_before": before,
        "clock_after": after,
    }
    # Reuse an isolated Python client on the same Docker bridge. No credentials cross stdout.
    probe = Path(__file__).with_name("redis_latency.py")
    client = [
        "docker",
        "run",
        "--rm",
        "-i",
        "--network",
        args.project + "_default",
        "--mount",
        "type=volume,source=" + args.project + "_read-keys,target=/read,readonly",
        "python:3.13-slim",
        "python",
        "-",
        str(args.rows),
    ]
    result["redis_snapshot_get"] = json.loads(
        subprocess.check_output(client, input=probe.read_bytes(), timeout=90)
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf8") as output:
        json.dump(result, output, indent=2)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", required=True, type=Path)
    parser.add_argument("--compose-override", type=Path, help="Optional network overlay used at startup")
    parser.add_argument("--project", required=True)
    parser.add_argument("--rows", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--timeout", type=int, default=420)
    run(parser.parse_args())
