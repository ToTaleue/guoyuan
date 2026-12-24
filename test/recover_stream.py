"""Exercise real fault recovery in a new, isolated Compose project containing only generated data."""

import argparse
import json
import os
import re
import subprocess
import sys
import time
import uuid
from pathlib import Path
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]


def check(condition, description):
    if not condition:
        raise AssertionError(description)


class Drill:
    def __init__(self, port, compose_override=None):
        self.compose_override = compose_override
        self.name = "guoyuan-drill-" + uuid.uuid4().hex[:12]
        self.env = dict(
            os.environ,
            COMPOSE_PROJECT_NAME=self.name,
            STREAM_IMAGE_TAG=self.name,
            STREAM_PROJECT_NAME=self.name,
            PROFILE_FEATURES="false",
            DASHBOARD_PORT=str(port),
            REPLAY_MODE="demo",
            REPLAY_DIR="./data-pipelines/replay",
            RULE_DIR="./backend/alert-service",
            ALERT_PROFILE="balanced",
            ALERT_PUBLISH="false",
            RESTORE_FROM="",
            FROM_DAY="1900-01-01",
            UNTIL_DAY="2026-02-06",
            DAY_PAUSE_MS="0",
            CHECK_LATE="true",
        )
        self.port = port
        self.http = build_opener(ProxyHandler({}))

    def compose(self, *args, restore="", silent=False):
        command = [
            "docker",
            "compose",
            "-f",
            "docker-compose.stream.yml",
            *(["-f", str(self.compose_override)] if self.compose_override else []),
            "-p",
            self.name,
            "--profile",
            "replay",
            *args,
        ]
        result = subprocess.run(
            command,
            env=dict(self.env, RESTORE_FROM=restore),
            check=True,
            cwd=ROOT,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf8",
            timeout=1200,
        )
        if result.stdout and not silent:
            print(result.stdout.rstrip(), flush=True)
        return result.stdout

    def api(self, path):
        with self.http.open(f"http://127.0.0.1:{self.port}/api/stream/{path}", timeout=10) as response:
            return json.load(response)

    def flink(self, path):
        command = ("exec", "-T", "jobmanager", "curl", "-fsS", "--max-time", "4")
        return json.loads(self.compose(*command, f"http://127.0.0.1:8081/jobs/{path}", silent=True))

    def job(self):
        [job] = self.flink("overview")["jobs"]
        check(job["name"] == "guoyuan-daily-v1", "Unexpected job")
        return job

    def recovered(self, savepoint):
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            try:
                job = self.job()
                details = self.flink(job["jid"] + "/checkpoints")
                restored = details["latest"].get("restored")
                if job["state"] == "RUNNING" and restored and details["latest"].get("completed"):
                    check(restored["is_savepoint"] == bool(savepoint), "Wrong recovery mode")
                    path = restored["external_path"]
                    if savepoint:
                        check(path == savepoint, "Unexpected savepoint")
                    else:
                        check(path.startswith("s3://guoyuan-state/checkpoints/"), "Checkpoint not on S3")
                    print("Restored", path, flush=True)
                    return
            except (subprocess.CalledProcessError, ValueError, KeyError):
                pass
            time.sleep(2)
        raise RuntimeError("Recovery deadline exceeded")

    def accept(self, rows, states):
        result = subprocess.run(
            [
                sys.executable,
                "test/accept_stream.py",
                "--rows",
                str(rows),
                "--states",
                str(states),
                "--port",
                str(self.port),
                "--late",
                "1",
            ],
            env=self.env,
            cwd=ROOT,
            stdout=subprocess.PIPE,
            check=True,
            timeout=240,
        )
        data = json.loads(result.stdout)
        print(json.dumps(data, ensure_ascii=False), flush=True)
        return data["health"]["kafka"]["end"]

    def publish(self, start, end):
        return self.compose(
            "run",
            "--rm",
            "--no-deps",
            "-e",
            "FROM_DAY=" + start,
            "-e",
            "UNTIL_DAY=" + end,
            "-e",
            "CHECK_LATE=false",
            "replay",
        )

    def alerts(self, published, expected, total_inputs):
        deadline = time.monotonic() + 150
        last = "waiting"
        while time.monotonic() < deadline:
            try:
                row = self.api("latest")["assets"][0]
                result = self.api(
                    f"alerts?batch={row['batch_id']}&asset={row['wind_code']}&measure={row['measure']}"
                )
                status, channel = result["status"], result["channel"]
                hist = status["totals"]
                n = hist["events"]
                last = str((hist, channel))
                if not (
                    status["consuming"]
                    and status["publishing"] == published
                    and hist["decisions"] == 240
                    and n > 0
                    and hist["pending"] == (0 if published else n)
                    and channel["connected"]
                    and channel["received"] == (n if published else 0)
                ):
                    time.sleep(2)
                    continue
                group = "risk-" + status["ruleVersion"]
                progress = self.compose(
                    "exec",
                    "-T",
                    "kafka",
                    "/opt/kafka/bin/kafka-consumer-groups.sh",
                    "--bootstrap-server",
                    "kafka:9092",
                    "--group",
                    group,
                    "--describe",
                    silent=True,
                )
                if not re.search(
                    rf"guoyuan\.risk\.features\.v1\s+0\s+{total_inputs}\s+{total_inputs}\s+0\s", progress
                ):
                    last = "waiting for the risk consumer to commit every input"
                    time.sleep(2)
                    continue
                if expected is not None:
                    check(n == expected, "Duplicate notification in SQL")
                offset = self.compose(
                    "exec",
                    "-T",
                    "kafka",
                    "/opt/kafka/bin/kafka-get-offsets.sh",
                    "--bootstrap-server",
                    "kafka:9092",
                    "--topic",
                    "alert.triggered",
                    silent=True,
                )
                check(
                    offset.strip() == f"alert.triggered:0:{n if published else 0}",
                    "Duplicate or missing publication",
                )
                print("Verified risk inputs", total_inputs, hist, channel, flush=True)
                return n
            except (URLError, subprocess.CalledProcessError, IndexError, KeyError) as error:
                last = str(error)
            time.sleep(2)
        raise RuntimeError("Alert recovery deadline exceeded: " + last)

    def exercise(self):
        print(f"Starting disposable test project {self.name} on 127.0.0.1:{self.port}", flush=True)
        self.compose("up", "--build", "-d")
        check(self.accept(100, 20) == 127, "Unexpected first offset")
        self.compose("restart", "taskmanager")
        self.recovered(None)
        self.publish("2026-02-09", "2026-03-06")
        check(self.accept(180, 100) == 227, "Unexpected second offset")

        job_id = self.job()["jid"]
        log = self.compose(
            "exec",
            "-T",
            "jobmanager",
            "/opt/flink/bin/flink",
            "stop",
            "--savepointPath",
            "s3://guoyuan-state/savepoints",
            job_id,
        )
        path = re.search(r"s3://guoyuan-state/savepoints/savepoint-[a-z0-9-]+", log)
        check(path, "No completed savepoint returned")
        self.compose(
            "up",
            "-d",
            "--no-deps",
            "--no-build",
            "--force-recreate",
            "--wait",
            "--wait-timeout",
            "90",
            "jobmanager",
            "taskmanager",
            restore=path.group(),
        )
        self.recovered(path.group())
        self.publish("2026-03-09", "2026-04-24")
        check(self.accept(320, 240) == 402, "Unexpected final offset")
        again = self.publish("2026-01-05", "2026-04-24")
        check("observations=0 " in again and self.accept(320, 240) == 402, "Repeat not idempotent")

        # Interrupt after SQL commit and before the first publication. Recreate only the alert process.
        events = self.alerts(False, None, 240)
        self.env["ALERT_PUBLISH"] = "true"
        self.compose("up", "-d", "--no-deps", "--no-build", "alert-service")
        self.alerts(True, events, 240)
        def technical_snapshot():
            fields = ("wind_code", "ema_12", "ema_26", "ema_50", "macd_dif", "macd_dea", "macd_cross",
                      "bollinger_upper_20", "rsi_14", "anomaly_z_20", "event_types", "event_id")
            return [{key: row[key] for key in fields} for row in self.api("latest")["assets"]]

        recovered_features = technical_snapshot()
        check(any(row["ema_50"] is not None for row in recovered_features), "EMA state did not survive restore")

        # A cold replay from earliest deliberately sends the same features through Kafka twice.
        self.compose(
            "up",
            "-d",
            "--no-deps",
            "--no-build",
            "--force-recreate",
            "--wait",
            "--wait-timeout",
            "90",
            "jobmanager",
            "taskmanager",
        )
        self.alerts(True, events, 480)
        check(self.accept(320, 240) == 402, "Duplicate after cold replay")
        check(technical_snapshot() == recovered_features, "Restored technical features differ from cold replay")

        normal = self.api("latest")
        try:
            self.compose("stop", "redis")
            backup = self.api("latest")
            check(
                backup["source"] == "clickhouse" and backup["assets"] == normal["assets"],
                "Bad cache fallback",
            )
        finally:
            self.compose("up", "-d", "--no-build", "--no-deps", "redis")
        for _ in range(30):
            try:
                if self.api("latest") == normal:
                    print("Redis rebuilt. Recovery drill passed.", flush=True)
                    return
            except URLError:
                pass
            time.sleep(1)
        raise RuntimeError("Cache did not warm up")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=18766, type=int)
    parser.add_argument("--compose-override", type=Path, help="Optional local network overlay")
    args = parser.parse_args()
    test = Drill(args.port, args.compose_override)
    try:
        test.exercise()
    finally:
        # Preserve named volumes for inspection. Never shut down the user's existing Compose project.
        test.compose("stop")
