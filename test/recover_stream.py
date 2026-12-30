"""Exercise real fault recovery in a new, isolated Compose project containing only generated data."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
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

from benchmark_stream import summary

ROOT = Path(__file__).resolve().parents[1]


def check(condition, description):
    if not condition:
        raise AssertionError(description)


class Drill:
    def __init__(self, port, compose_override=None, enable_live_quotes_on_restore=False,
                 resize_from_image=None, resize_image=None):
        self.compose_override = compose_override
        self.enable_live_quotes_on_restore = enable_live_quotes_on_restore
        self.resize_image = resize_image
        self.name = "guoyuan-drill-" + uuid.uuid4().hex[:12]
        self.env = dict(
            os.environ,
            COMPOSE_PROJECT_NAME=self.name,
            STREAM_IMAGE_TAG=self.name,
            STREAM_PROJECT_NAME=self.name,
            PROFILE_FEATURES="true",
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
        if enable_live_quotes_on_restore:
            self.env["REPLAY_LIVE_QUOTES_ENABLED"] = "false"
        if resize_from_image:
            self.env.update(STREAM_IMAGE_TAG=resize_from_image, REPLAY_COMPUTE_PARALLELISM="1", REPLAY_TASK_SLOTS="4")
        self.port = port
        self.evidence = {"project": self.name}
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
                if (job["state"] == "RUNNING" and restored and details["latest"].get("completed")
                        and restored["is_savepoint"] == bool(savepoint)):
                    # After a kill, REST can still report the prior savepoint restore until recovery begins.
                    path = restored["external_path"]
                    if savepoint:
                        check(path == savepoint, "Unexpected savepoint")
                    else:
                        check(path.startswith("s3://guoyuan-state/checkpoints/"), "Checkpoint not on S3")
                    print("Restored", path, flush=True)
                    return restored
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

    def publish(self, start, end, pause_ms=0):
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
            "-e",
            f"DAY_PAUSE_MS={pause_ms}",
            "replay",
        )

    def alerts(self, published, expected, minimum_inputs):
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
                offsets = re.search(r"guoyuan\.risk\.features\.v1\s+0\s+(\d+)\s+(\d+)\s+0\s", progress)
                if not offsets or offsets[1] != offsets[2] or int(offsets[1]) < minimum_inputs:
                    last = "waiting for the risk consumer to commit every input"
                    time.sleep(2)
                    continue
                input_count = int(offsets[1])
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
                print("Verified risk inputs", input_count, hist, channel, flush=True)
                return n, input_count
            except (URLError, subprocess.CalledProcessError, IndexError, KeyError) as error:
                last = str(error)
            time.sleep(2)
        raise RuntimeError("Alert recovery deadline exceeded: " + last)

    def clickhouse(self, sql):
        return self.compose("exec", "-T", "clickhouse", "clickhouse-client", "--query", sql, silent=True)

    def warehouse_snapshot(self):
        tables = {
            "daily": "* EXCEPT (written_at, feature_calc_ns, state_inference_ns)",
            "market_group": "* EXCEPT (written_at)",
            "cep_match": "*",
            "late": "* EXCEPT (received_at)",
        }
        snapshot = {}
        for table, columns in tables.items():
            rows = self.clickhouse(f"SELECT {columns} FROM guoyuan.{table} FINAL ORDER BY ALL FORMAT TSV")
            snapshot[table] = {"rows": len(rows.splitlines()), "sha256": sha256(rows.encode()).hexdigest()}
        return snapshot

    def timings(self):
        rows = self.clickhouse("""
            SELECT toUnixTimestamp64Milli(written_at) - producer_ms, feature_calc_ns / 1000000
            FROM guoyuan.daily FINAL WHERE producer_ms IS NOT NULL FORMAT TSV
        """)
        check(bool(rows.strip()), "Missing profiled feature timings")
        processing, compute = zip(*(map(float, line.split()) for line in rows.splitlines()), strict=True)
        ledger = self.compose("exec", "-T", "mysql", "sh", "-ec",
            'MYSQL_PWD=$(cat /alerts/alerts_mysql) exec mysql -ualert_service -Dguoyuan_alerts -BN -e "$1"',
            "sh", "SELECT TIMESTAMPDIFF(MICROSECOND,created_at,published_at)/1000 FROM alert_event "
            "WHERE published_at IS NOT NULL", silent=True)
        self.evidence["latency"] = {
            "kafka_create_to_clickhouse": summary(processing),
            "feature_compute": summary(compute),
            "alert_ledger_to_kafka_ack_including_outbox_pause": summary(map(float, ledger.splitlines())),
        }

    def interrupt_replay(self):
        with ThreadPoolExecutor(max_workers=1) as executor:
            replay = executor.submit(self.publish, "2026-02-09", "2026-03-06", 1200)
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline and not replay.done():
                health = self.api("health")
                end = health["kafka"]["end"]
                if end is not None and 127 < end < 227:
                    started = time.monotonic()
                    self.compose("kill", "-s", "SIGKILL", "taskmanager")
                    self.compose("start", "taskmanager")
                    restored = self.recovered(None)
                    self.evidence["checkpoint_recovery"] = {
                        "kafka_end_observed_before_kill": end,
                        "checkpoint_id": restored["id"],
                        "seconds_to_running_with_completed_checkpoint": round(time.monotonic() - started, 2),
                    }
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError("Could not interrupt before the paced replay completed")
            replay.result()

    def savepoint_and_restore(self, *, image=None, parallelism=None, enable_live_quotes=False):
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
        if image:
            self.env.update(STREAM_IMAGE_TAG=image, REPLAY_COMPUTE_PARALLELISM=str(parallelism))
        if enable_live_quotes:
            self.env["REPLAY_LIVE_QUOTES_ENABLED"] = "true"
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
        if parallelism:
            restored = self.flink(self.job()["jid"])
            for name in ("1d event time", "20 changes + frozen model", "DWS daily"):
                vertices = [v for v in restored["vertices"] if v["name"].startswith(name)]
                if name == "DWS daily" and not vertices:
                    vertices = [v for v in restored["vertices"] if name in v["name"]]
                check(len(vertices) == 1 and vertices[0]["parallelism"] == parallelism
                      and vertices[0]["maxParallelism"] == 128, f"Unexpected {name} parallelism after restore")
            self.evidence.setdefault("savepoint_rescaling", []).append({
                "path": path.group(), "parallelism": parallelism, "max_parallelism": 128,
            })

    def exercise(self):
        print(f"Starting disposable test project {self.name} on 127.0.0.1:{self.port}", flush=True)
        self.compose("up", "--no-build" if self.resize_image else "--build", "-d")
        check(self.accept(100, 20) == 127, "Unexpected first offset")
        if self.resize_image:
            self.savepoint_and_restore(image=self.resize_image, parallelism=4)
        self.interrupt_replay()
        check(self.accept(180, 100) == 227, "Unexpected second offset")
        self.savepoint_and_restore(image=self.resize_image, parallelism=1 if self.resize_image else None,
                                   enable_live_quotes=self.enable_live_quotes_on_restore)
        self.publish("2026-03-09", "2026-04-24")
        check(self.accept(320, 240) == 402, "Unexpected final offset")
        if self.enable_live_quotes_on_restore:
            quotes = self.compose("exec", "-T", "kafka", "/opt/kafka/bin/kafka-get-offsets.sh",
                                  "--bootstrap-server", "kafka:9092", "--topic", "guoyuan.replay.quotes.v1", silent=True)
            count = re.fullmatch(r"guoyuan\.replay\.quotes\.v1:0:(\d+)", quotes.strip())
            check(count and int(count[1]) == 140, f"Expected 140 post-savepoint quotes, got {quotes.strip()!r}")
            self.evidence["live_quotes_after_savepoint"] = int(count[1])
        again = self.publish("2026-01-05", "2026-04-24")
        check("observations=0 " in again and self.accept(320, 240) == 402, "Repeat not idempotent")

        # Interrupt after SQL commit and before the first publication. Recreate only the alert process.
        events, inputs = self.alerts(False, None, 240)
        self.env["ALERT_PUBLISH"] = "true"
        self.compose("up", "-d", "--no-deps", "--no-build", "alert-service")
        self.alerts(True, events, inputs)
        self.timings()
        recovered_features = self.warehouse_snapshot()
        check(any(row["ema_50"] is not None for row in self.api("latest")["assets"]), "EMA state did not survive restore")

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
        _, cold_inputs = self.alerts(True, events, inputs + 240)
        check(self.accept(320, 240) == 402, "Duplicate after cold replay")
        check(self.warehouse_snapshot() == recovered_features, "Restored warehouse results differ from cold replay")
        self.evidence["cold_replay_matches"] = recovered_features
        self.evidence["alerts"] = {"decisions": 240, "unique_notifications": events, "duplicate_publications": 0,
                                   "verified_dashboard_received": events, "risk_inputs_after_recovery": inputs,
                                   "risk_inputs_after_cold_replay": cold_inputs}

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
                    self.evidence["redis_rebuilt"] = True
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
    parser.add_argument("--enable-live-quotes-on-restore", action="store_true",
                        help="Create a savepoint with the Kafka workbench path disabled and enable it on restore")
    parser.add_argument("--resize-from-image", metavar="TAG", help="Start from a prebuilt P=1 baseline image tag")
    parser.add_argument("--resize-image", metavar="TAG", help="Restore to a prebuilt candidate at P=4 then P=1")
    parser.add_argument("--output", type=Path, help="Write verified counts and timing summaries to a new JSON file")
    args = parser.parse_args()
    if args.output and args.output.exists():
        parser.error("--output must be a new file")
    if bool(args.resize_from_image) != bool(args.resize_image):
        parser.error("Provide both --resize-from-image and --resize-image")
    test = Drill(args.port, args.compose_override, args.enable_live_quotes_on_restore,
                 args.resize_from_image, args.resize_image)
    try:
        test.exercise()
        if args.output:
            with args.output.open("x", encoding="utf-8") as stream:
                json.dump(test.evidence, stream, indent=2)
                stream.write("\n")
    finally:
        # Preserve named volumes for inspection. Never shut down the user's existing Compose project.
        test.compose("down")
