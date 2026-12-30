"""Read-only GET latency probe used inside the benchmark client container."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
import socket
import statistics
import threading
import time
from pathlib import Path


def read_client(rows, key, warmup, samples, barrier):
    durations = []
    try:
        with socket.create_connection(("redis", 6379), timeout=4) as client, client.makefile("rb") as reader:
            client.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            client.sendall(b"*2\r\n$4\r\nAUTH\r\n$%d\r\n" % len(key) + key + b"\r\n")
            if reader.readline() != b"+OK\r\n":
                raise RuntimeError("Redis client could not connect")
            barrier.wait(timeout=30)
            for i in range(warmup + samples):
                if i == warmup:
                    barrier.wait(timeout=60)
                    measured_start = time.perf_counter_ns()
                start = time.perf_counter_ns()
                client.sendall(b"GET guoyuan:replay:daily:v1\r\n")
                line = reader.readline()
                if not line.startswith(b"$") or int(line[1:]) < 1:
                    raise RuntimeError("Expected a cache hit")
                length = int(line[1:])
                body = reader.read(length + 2)
                elapsed = (time.perf_counter_ns() - start) / 1e6
                if not body.endswith(b"\r\n") or len(body) != length + 2:
                    raise RuntimeError("Partial snapshot")
                if i >= warmup:
                    durations.append(elapsed)
            measured_end = time.perf_counter_ns()
        if sum(int(a["observations"]) for a in json.loads(body)) != rows:
            raise RuntimeError("Unexpected cached observation count")
        return durations, length, measured_start, measured_end
    except BaseException:
        barrier.abort()
        raise


def measure(rows, clients=1, warmup=100, samples=1000):
    if rows < 1 or clients < 1 or warmup < 0 or samples < 1:
        raise ValueError("Expected positive rows, clients and samples, and nonnegative warmup")
    key = Path("/read/redis").read_bytes().strip()
    barrier = threading.Barrier(clients)
    with ThreadPoolExecutor(max_workers=clients) as executor:
        futures = [executor.submit(read_client, rows, key, warmup, samples, barrier) for _ in range(clients)]
        results = [future.result() for future in futures]
    durations = sorted(t for values, _, _, _ in results for t in values)
    elapsed_seconds = (max(r[3] for r in results) - min(r[2] for r in results)) / 1e9
    sizes = {r[1] for r in results}
    if len(sizes) != 1:
        raise RuntimeError("Snapshot size changed across clients")
    return {
        "clients": clients,
        "pipeline": 1,
        "samples": len(durations),
        "bytes": sizes.pop(),
        "warmup": warmup,
        "qps": len(durations) / elapsed_seconds,
        "p50_ms": statistics.median(durations),
        "p95_ms": durations[math.ceil(len(durations) * .95) - 1],
        "p99_ms": durations[math.ceil(len(durations) * .99) - 1],
        "max_ms": max(durations),
        "at_least_10ms": sum(t >= 10 for t in durations),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rows", type=int)
    parser.add_argument("--clients", type=int, default=1)
    parser.add_argument("--warmup", type=int, default=100)
    parser.add_argument("--samples", type=int, default=1000)
    args = parser.parse_args()
    print(json.dumps(measure(args.rows, args.clients, args.warmup, args.samples)))
