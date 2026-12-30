# /// script
# requires-python = ">=3.12"
# dependencies = ["pyarrow==26.0.1"]
# ///
"""Check the replay ledger and event topic directly against a frozen Python reference."""

import argparse
import json
import math
import subprocess
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

import pyarrow.parquet as pq

KAFKA = "/opt/kafka/bin/"
TOPIC = "alert.triggered"


def require(condition, detail):
    if not condition:
        raise AssertionError(detail)


def review_flags(group, last):
    if "onset_alert" not in last:
        return {}
    low = last["onset_ready"] and last["onset_score"] is not None and last["onset_score"] <= last["onset_threshold"]
    size = last["onset_quiet"] + 1
    recent = sorted(group, key=lambda r: r["trade_date"])[-size:]
    small = len(recent) == size and all(r["shock"] < last["shock_gate"] for r in recent)
    return {"lowOnset": low, "calmLowOnset": low and small}


def compose(service, *args, timeout=120):
    cmd = ["docker", "compose", "-f", "docker-compose.stream.yml", "exec", "-T", service, *args]
    return subprocess.check_output(cmd, timeout=timeout).decode("utf8").splitlines()


def sql(statement):
    return compose(
        "mysql",
        "sh",
        "-ec",
        "MYSQL_PWD=$(cat /alerts/alerts_mysql) mysql --protocol=TCP "
        "-h 127.0.0.1 -ualert_service -Dguoyuan_alerts --default-character-set=utf8mb4 "
        '--skip-column-names --batch --raw -e "$1"',
        "verify",
        statement,
    )


def end(topic):
    [line] = compose(
        "kafka", KAFKA + "kafka-get-offsets.sh", "--bootstrap-server", "kafka:9092", "--topic", topic
    )
    name, partition, offset = line.split(":")
    require(name == topic and partition == "0", "Unexpected feed")
    return int(offset)


def published(n):
    if not n:
        return []
    lines = compose(
        "kafka",
        KAFKA + "kafka-console-consumer.sh",
        "--bootstrap-server",
        "kafka:9092",
        "--topic",
        TOPIC,
        "--partition",
        "0",
        "--offset",
        "earliest",
        "--max-messages",
        str(n),
        "--timeout-ms",
        "20000",
        "--formatter-property",
        "print.key=true",
    )
    require(len(lines) == n, "Incomplete Kafka history")
    result = []
    for line in lines:
        key, payload = line.split("\t", 1)
        event = json.loads(payload)
        require(event["event_id"] == key and event["replay"] is True, "Invalid Kafka key or source")
        result.append(event)
    return result


def reference(folder):
    data = pq.read_table(folder / "reference.parquet").to_pylist()
    rows = {(r["wind_code"], r["trade_date"]): r for r in data}
    require(len(rows) == len(data) and rows, "Missing or duplicate reference")
    return rows, json.loads((folder / "report.json").read_text(encoding="utf8"))


def verify(args):
    rows, report = reference(args.expected)
    count = len(rows)
    version = report["rule_version"]
    require(len(version) == 64 and all(c in "abcdef0123456789" for c in version), "Invalid rule")
    predicate = f" WHERE rule_version='{version}'"
    [registered] = sql("SELECT checksum FROM alert_rule" + predicate)
    require(registered == report["sha256"], "Different rule snapshot")
    fired = {}
    grouped = {}
    maxima = {"score": 0.0, "shock": 0.0, "volatility_20": 0.0, "volatility_95": 0.0}
    for line in sql("SELECT result FROM risk_daily" + predicate):
        a = json.loads(line)
        key = a["wind_code"], a["trade_date"]
        b = rows.pop(key, None)
        require(b is not None, f"Unknown or duplicate observation {key}")
        for name in ["batch_id", "measure", "model_version", "rule_version", "event_id", "watch"]:
            require(a.get(name) == b[name], f"Mismatch {key} {name}")
        require(
            a["crossing"] == b["baseline"] and a["replay"] is True and a["simulated"] is False,
            f"Alert provenance {key}",
        )
        reminder = a.get("persistent_reminder", False)
        if "watch_entry" in b:
            require(a["watch_entry"] == b["watch_entry"], f"Watch entry mismatch {key}")
        require(reminder == b.get("persistent_reminder", False), f"Reminder mismatch {key}")
        first = a.get("onset_alert", False)
        primary = a["crossing"] or a["new_shock"]
        require(int(primary) + int(reminder) + int(first) == int(b[report["profile"]]), f"Rule mismatch {key}")
        if report["profile"] == "discovery":
            settings = report["onset_study"]
            require(
                a["onset_ready"] == b["onset_ready"] and first == b["onset_alert"]
                and a["onset_threshold"] == settings["threshold"] and a["onset_quiet"] == settings["quiet"]
                and a["onset_gap"] == settings["gap"] and a["onset_version"] == "episode-onset-v1",
                f"Onset mismatch {key}",
            )
            score = a["onset_score"]
            require((score is None) == (b["onset_score"] is None), f"Missing onset input {key}")
            if score is not None:
                require(math.isclose(score, b["onset_score"], rel_tol=1e-12, abs_tol=1e-10),
                        f"Onset score mismatch {key}")
        if report["profile"] in ("persistent", "discovery"):
            require((a["crossing"] or a["new_shock"]) == b["balanced"], f"Lost primary decision {key}")
            require(a["reminder_threshold"] == report["persistence"]["threshold"]
                    and a["reminder_gap"] == report["persistence"]["gap"], f"Wrong reminder setting {key}")
        for name, error in maxima.items():
            expected = b["vol20" if name == "volatility_20" else name]
            require(
                math.isclose(a[name], expected, rel_tol=1e-12, abs_tol=1e-10), f"Score mismatch {key} {name}"
            )
            maxima[name] = max(error, abs(a[name] - expected))
        grouped.setdefault(key[0], []).append(a)
        if a["event_id"]:
            fired[a["event_id"]] = a
    require(not rows and len(fired) == report["events"], "Ledger incomplete")
    outbox = sql("SELECT payload FROM alert_event" + predicate)
    require(len(outbox) == len(fired), "Event cardinality differs")
    for line in outbox:
        a = json.loads(line)
        require(fired.get(a["event_id"]) == a, "Inconsistent event receipt")
    [pending] = sql("SELECT count(*) FROM alert_event" + predicate + " AND published_at IS NULL")
    require(int(pending) == (len(fired) if args.staged else 0), "Bad outbox state")
    features = end("guoyuan.risk.features.v1")
    require(features >= count, "Kafka features missing")
    total = end(TOPIC)
    seen = set()
    for event in published(total):
        if event["rule_version"] == version:
            require(fired.get(event["event_id"]) == event, "Unexpected notification")
            seen.add(event["event_id"])
    require(seen == (set() if args.staged else set(fired)), "Kafka publication incomplete")
    overview = []
    for group in grouped.values():
        if report["profile"] in ("persistent", "discovery"):
            remaining = quiet = onset_wait = 0
            for item in sorted(group, key=lambda v: v["trade_date"]):
                if "previous_score" not in item:
                    remaining = quiet = onset_wait = 0
                threshold = item["reminder_threshold"]
                expected = (
                    not (item["crossing"] or item["new_shock"]) and remaining == 0
                    and item["score"] >= threshold and item.get("previous_score", 0) >= threshold
                )
                require(expected == item["persistent_reminder"], "Wrong reminder timing")
                baseline = expected or item["crossing"] or item["new_shock"]
                remaining = item["reminder_gap"] - 1 if baseline else max(0, remaining - 1)
                require(item["cooldown_remaining"] == remaining, "Wrong committed cooldown")
                if report["profile"] == "discovery":
                    ready = not baseline and quiet == item["onset_quiet"]
                    first = ready and onset_wait == 0 and item["onset_score"] > item["onset_threshold"]
                    quiet = 0 if baseline else min(item["onset_quiet"], quiet + 1)
                    onset_wait = item["onset_gap"] - 1 if first else max(0, onset_wait - 1)
                    require(first == item["onset_alert"] and ready == item["onset_ready"], "Wrong first alert")
                    require(quiet == item["quiet_observations"] and onset_wait == item["onset_remaining"],
                            "Wrong discovery clock")
        last = max(group, key=lambda a: a["trade_date"])
        overview.append(
            {
                "code": last["wind_code"],
                "measure": last["measure"],
                "day": last["trade_date"],
                "score": last["score"],
                "watch": last["watch"],
                "watchEntry": last.get("watch_entry", False),
                **({"onsetAlert": last["onset_alert"]} if "onset_alert" in last else {}),
                **({"onsetScore": last["onset_score"]} if last.get("onset_score") is not None else {}),
                **review_flags(group, last),
            }
        )
    overview.sort(key=lambda item: (item["code"], item["measure"]))
    if not args.staged:
        http = build_opener(ProxyHandler({}))
        for code, group in grouped.items():
            group.sort(key=lambda a: a["trade_date"], reverse=True)
            a = group[0]
            req = urlencode({"batch": a["batch_id"], "asset": code, "measure": a["measure"], "limit": 100})
            with http.open(f"http://127.0.0.1:{args.port}/api/stream/alerts?{req}", timeout=10) as response:
                data = json.load(response)
            require(data["history"]["latest"] == [a], f"Latest API mismatch for {code}")
            require(data["history"]["overview"] == overview, f"Risk overview mismatch for {code}")
            require(
                data["history"]["events"] == [r for r in group if r["event_id"]][:100],
                f"Event API mismatch for {code}",
            )
            require(
                data["channel"]["connected"] and data["status"]["ruleVersion"] == version,
                "Unexpected channel",
            )
    print(
        json.dumps(
            {
                "profile": report["profile"],
                "assets": len(grouped),
                "decisions": count,
                "events": len(fired),
                "pending": int(pending),
                "feature_messages": features,
                "topic_messages": total,
                "unique_published": len(seen),
                "api_assets": 0 if args.staged else len(grouped),
                "max_absolute_error": maxima,
                "latest_watch": sum(a["watch"] for a in overview),
                "mismatches": 0,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected", type=Path, required=True)
    parser.add_argument("--port", default=18765, type=int)
    parser.add_argument("--staged", action="store_true", help="Expect held outbox and no Kafka notifications")
    verify(parser.parse_args())
