"""Read-only GET latency probe used inside the benchmark client container."""

import json
import socket
import statistics
import sys
import time
from pathlib import Path


def measure(rows):
    durations = []
    with socket.create_connection(("redis", 6379), timeout=4) as client, client.makefile("rb") as reader:
        client.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        key = Path("/read/redis").read_bytes().strip()
        client.sendall(b"*2\r\n$4\r\nAUTH\r\n$%d\r\n" % len(key) + key + b"\r\n")
        if reader.readline() != b"+OK\r\n":
            raise RuntimeError("Redis client could not connect")
        for i in range(1100):
            start = time.perf_counter_ns()
            client.sendall(b"GET guoyuan:replay:daily:v1\r\n")
            line = reader.readline()
            if not line.startswith(b"$") or int(line[1:]) < 1:
                raise RuntimeError("Expected a cache hit")
            body = reader.read(int(line[1:]) + 2)
            elapsed = (time.perf_counter_ns() - start) / 1e6
            if not body.endswith(b"\r\n") or len(body) != int(line[1:]) + 2:
                raise RuntimeError("Partial snapshot")
            if i >= 100:
                durations.append(elapsed)
    if sum(int(a["observations"]) for a in json.loads(body)) != rows:
        raise RuntimeError("Unexpected cached asset count")
    durations.sort()
    return {
        "clients": 1,
        "pipeline": 1,
        "samples": len(durations),
        "bytes": len(body) - 2,
        "warmup": 100,
        "p50_ms": statistics.median(durations),
        "p95_ms": durations[949],
        "p99_ms": durations[989],
        "max_ms": max(durations),
        "at_least_10ms": sum(t >= 10 for t in durations),
    }


if __name__ == "__main__":
    print(json.dumps(measure(int(sys.argv[1]))))
