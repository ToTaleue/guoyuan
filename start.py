# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///
"""Start the authenticated workbench and stream replay from the same task-one history package."""

import argparse
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parent
sys.path[:0] = [str(ROOT / "data-pipelines"), str(ROOT / "test")]
from accept_features import verify
from ingest.history_manifest import digest, read_manifest


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def load(path):
    return json.loads(path.read_bytes())


def write_new(path, value):
    with path.open("x", encoding="utf8") as output:
        json.dump(value, output, indent=2)


def compute(script, *args):
    subprocess.run([sys.executable, ROOT / "data-pipelines" / script, *args], cwd=ROOT, check=True)


def frozen_models(reference, package):
    files = load(reference / "manifest.json")["files"]
    for name in ("models.json", "report.json"):
        require(digest(reference / name) == files[name]["sha256"], f"Invalid frozen artifact: {name}")
    require(load(reference / "report.json")["package_id"] == package, "Frozen models use a different package")
    return reference / "models.json"


def prepare(warehouse, package, folder, frozen_daily=None, signal_profile="classic", alert_profile="balanced"):
    from modeling.regime.features import CONTEXT_VERSION, EQUITIES, EQUITY_VERSION

    daily, rule, replay = (folder / name for name in ("daily", "rule", "replay"))
    require(signal_profile in ("classic", "enhanced"), "Unknown signal profile")
    require(alert_profile in ("balanced", "persistent", "discovery"), "Unknown alert profile")
    discovery = alert_profile == "discovery"
    persistent = alert_profile in ("persistent", "discovery")
    enhanced = signal_profile == "enhanced"
    require(not discovery or enhanced, "Discovery requires --signal-profile enhanced.")
    design = "excess-v1" if enhanced else "base"
    pinned = frozen_models(frozen_daily, package) if frozen_daily is not None else None
    if not daily.exists():
        options = ["--models", pinned] if pinned else (["--equity-signals"] if enhanced else [])
        compute("modeling/build.py", "--warehouse", warehouse, "--output", daily, *options)
    models = load(daily / "models.json")
    require(
        {code for code, m in models.items() if m.get("input_version")} == (set(EQUITIES) if enhanced else set())
        and all(m.get("input_version") in (None, EQUITY_VERSION) for m in models.values()),
        "Equity models differ from --signal-profile. Choose matching models and a new --name.",
    )
    if pinned:
        require(models == load(pinned), "Frozen models differ. Choose a new --name.")
    daily_report = load(daily / "report.json")
    require(daily_report["package_id"] == package, "Different warehouse. Choose a new --name.")
    require(not enhanced or daily_report.get("cn_equity", {}).get("context_version") == CONTEXT_VERSION,
            "Missing or stale equity context. Choose a new --name.")
    manifest = load(daily / "manifest.json")
    for name, item in manifest["files"].items():
        require(
            Path(name).name == name and digest(daily / name) == item["sha256"], f"Damaged artifact {name}"
        )
    if not rule.exists():
        compute(
            "volatility/run.py", "freeze", "--daily-file", daily / "dws_asset_daily.parquet",
            "--output", rule, "--design", design,
            *(["--persistent"] if persistent else []),
            *(["--discovery"] if discovery else []),
        )
    require(digest(rule / "rule.json") == (rule / "rule.sha256").read_text().strip(), "Damaged risk rule")
    frozen_rule = load(rule / "rule.json")
    require(frozen_rule.get("design", "base") == design,
            "Risk rule differs from --signal-profile. Choose a new --name.")
    require(("persistence" in frozen_rule) == persistent and ("onset" in frozen_rule) == discovery,
            "Risk rule differs from --alert-profile. Choose a new --name.")
    study = folder / "research"
    if not study.exists():
        compute("research/run.py", "--daily-dir", daily, "--rule-dir", rule, "--output", study)
    report = study / "summary" / "research.json"
    research = load(report)
    onset = research["alerts"]["test"].get("onset_study")
    # Older discovery bundles predate the offline review.
    review = research["alerts"]["test"].get("calm_review")
    review_files = ("calm-review.csv", "calm-outcomes.csv")
    require(
        digest(report) == report.with_suffix(".sha256").read_text().strip()
        and research["daily_manifest_sha256"] == digest(daily / "manifest.json")
        and research["alerts"]["rule_sha256"] == digest(rule / "rule.json")
        and (not persistent or (research["alerts"].get("persistent_enabled")
                                and "coverage_study" in research["alerts"]["test"]))
        and (onset is not None) == discovery
        and all((review is not None) == (name in research["audit"]) for name in review_files)
        and (review is None or (discovery and review["notifications_enabled"] is False))
        and (not discovery or ("missed" in onset and all(
            onset.get(k) == frozen_rule["onset"][k] for k in ("threshold", "quiet", "gap")
        )))
        and all(
            (study / name).is_file() and digest(study / name) == research["audit"][name]
            for name in ("allocation.csv", "selection.json") + (review_files if review is not None else ())
        ),
        "Research artifact is stale or damaged. Choose a new --name.",
    )
    if not replay.exists():
        compute(
            "replay/prepare.py",
            "--warehouse",
            warehouse,
            "--models",
            daily / "models.json",
            "--output",
            replay,
        )
    summary = load(replay / "input.json")
    require(
        summary["package_id"] == package
        and summary["batch_id"] == research["batch_id"]
        and summary.get("turnover_rows", 0) > 0,
        "Expected a current full history replay including market turnover",
    )
    require(summary["sha256"] == digest(replay / "observations.ndjson"), "Damaged replay")
    require(summary["indicators_sha256"] == digest(replay / "indicators.ndjson"), "Damaged indicator replay")
    for model in models.values():
        version = model["model_version"]
        require(
            re.fullmatch("[0-9a-f]{64}", version)
            and digest(replay / "models" / (version + ".json")) == version,
            "Missing or damaged frozen model",
        )
    return summary, manifest["files"]["ads_market_regime.parquet"]["rows"]


def credentials(folder):
    name = os.getenv("GUOYUAN_AUTH_ADMIN_USERNAME")
    password = os.getenv("GUOYUAN_AUTH_ADMIN_PASSWORD")
    if name or password:
        require(
            name
            and name.strip()
            and len(name) <= 64
            and password
            and password.strip()
            and 15 <= len(password) <= 256,
            "Set both administrator variables, username 1–64 chars and password 15–256 chars",
        )
        return name, password
    path = folder / "admin.json"
    if not path.exists():
        write_new(path, {"username": "admin", "password": secrets.token_urlsafe(24)})
        if os.name != "nt":
            path.chmod(0o600)
    account = load(path)
    print(f"本机管理员凭据保存在 {path}，请勿共享此文件。", flush=True)
    return account["username"], account["password"]


def check_project(project, known, ports):
    """Never adopt another checkout's containers or a pre-existing project's volumes."""
    selector = "label=com.docker.compose.project=" + project
    template = '{{.Label "com.docker.compose.project.working_dir"}}\t{{.Label "com.docker.compose.service"}}\t{{.Ports}}'
    rows = subprocess.check_output(
        ["docker", "ps", "-a", "--filter", selector, "--format", template], encoding="utf-8", timeout=30
    ).splitlines()
    conflict = f"已有同名工程 {project}，请使用新的 --name。"
    if not known:
        require(not rows, conflict)
        volumes = subprocess.check_output(["docker", "volume", "ls", "-q", "--filter", selector], timeout=30)
        require(not volumes.strip(), conflict)
    active = {}
    for row in rows:
        folder, service, published = row.split("\t", 2)
        require(folder and Path(folder).resolve() == ROOT, conflict)
        active[service] = published
    for service, port in ports.items():
        if f":{port}->" in active.get(service, ""):
            continue
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError as error:
                raise SystemExit(f"{service} 本机端口 {port} 不可用，请改用其他端口。") from error


def compose(project, env, *args, team=False):
    command = ["docker", "compose", "-p", project]
    if team:
        command += ["-f", "docker-compose.warehouse.yml", "-f", "docker-compose.features.yml"]
    else:
        command += ["-f", "docker-compose.stream.yml"]
    subprocess.run(command + list(args), cwd=ROOT, env=env, check=True)


def wait_for_replay(port, expected, states, *, internal=False):
    client = build_opener(ProxyHandler({}))
    base = ("http://task2-features:8080" if internal else f"http://127.0.0.1:{port}") + "/api/stream/"

    def get(path):
        with client.open(base + path, timeout=10) as response:
            return json.load(response)

    deadline = time.monotonic() + 420
    status = "waiting for dashboard"
    while time.monotonic() < deadline:
        try:
            health = get("health")
            latest = get("latest")
            rows = sum(int(row["observations"]) for row in latest["assets"])
            k, f = health["kafka"], health["flink"]
            status = f"{rows}/{expected['rows']} · Kafka {k['committed']}/{k['end']} · Flink {f['state']}"
            if (
                rows == expected["rows"]
                and k["end"]
                and k["end"] == k["committed"]
                and f["state"] == "RUNNING"
                and f["checkpoints"]
                and latest["source"] == "redis"
            ):
                risk = get("alerts?batch=" + expected["batch_id"] + "&asset=000300.SH&measure=close")
                ledger = risk["status"]["totals"]
                if ledger["decisions"] == states and ledger["pending"] == 0:
                    return
                status += f" · 预警计算 {ledger['decisions']}/{states}"
        except (OSError, ValueError) as error:
            status = str(error)
        time.sleep(2)
    raise SystemExit("回放验收超时，" + status)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--warehouse", type=Path, default=ROOT / "cleaned-data" / "warehouse")
    parser.add_argument("--frozen-daily", type=Path, help="Reuse verified models from the same package")
    parser.add_argument("--signal-profile", choices=("classic", "enhanced"),
                        default=os.getenv("GUOYUAN_SIGNAL_PROFILE", "classic"),
                        help="Select the four-index regime inputs and volatility scoring design")
    parser.add_argument("--alert-profile", choices=("balanced", "persistent", "discovery"),
                        default=os.getenv("GUOYUAN_ALERT_PROFILE", "balanced"),
                        help="Add ongoing reminders or enable reminders plus first alerts with enhanced signals")
    parser.add_argument("--name", default="guoyuan-hub")
    parser.add_argument("--frontend-port", type=int, default=18000)
    parser.add_argument("--gateway-port", type=int, default=18080)
    parser.add_argument("--dashboard-port", type=int, default=18765)
    parser.add_argument("--no-build", action="store_true", help="Use previously built project images")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--stop", action="store_true", help="Stop the named workbench without removing data")
    mode.add_argument("--prepare-only", action="store_true")
    args = parser.parse_args()
    require(re.fullmatch("[a-z0-9][a-z0-9-]{0,39}", args.name), "Invalid --name")
    ports = {args.frontend_port, args.gateway_port, args.dashboard_port}
    require(
        len(ports) == 3 and min(ports) >= 1024 and max(ports) < 65536, "Select three distinct local ports"
    )
    folder = ROOT / "data" / "workbenches" / args.name
    marker = folder / "package.json"
    stream, team = args.name + "-stream", args.name + "-team"
    env = dict(
        os.environ,
        STREAM_PROJECT_NAME=stream,
        STREAM_IMAGE_TAG=args.name,
        DASHBOARD_PORT=str(args.dashboard_port),
        GUOYUAN_FRONTEND_PORT=str(args.frontend_port),
        GUOYUAN_GATEWAY_PORT=str(args.gateway_port),
        REPLAY_MODE="file",
        ALERT_PROFILE=args.alert_profile,
        ALERT_PUBLISH="true",
        RESTORE_FROM="",
        FROM_DAY="1900-01-01",
        UNTIL_DAY="2299-12-31",
        DAY_PAUSE_MS="0",
        CHECK_LATE="false",
        COMPOSE_PROFILES="",
        PROFILE_FEATURES="false",
        REPLAY_DIR=str(folder / "replay"),
        DAILY_DIR=str(folder / "daily"),
        RULE_DIR=str(folder / "rule"),
        RESEARCH_DIR=str(folder / "research" / "summary"),
    )
    if args.stop:
        require(marker.is_file(), "Unknown local project. Use the original --name.")
        check_project(team, True, {})
        check_project(stream, True, {})
        env["GUOYUAN_PACKAGE_DIR"] = load(marker)["warehouse"]
        compose(team, env, "stop", team=True)
        compose(stream, env, "stop")
        return
    warehouse = args.warehouse.resolve()
    require(
        (warehouse / "manifest.json").is_file(), "请用 --warehouse 指定含 manifest.json 的历史交付包目录。"
    )
    package = read_manifest(warehouse)["package_id"]
    if marker.exists():
        require(load(marker)["package_id"] == package, "请为新数据包使用新的 --name，原项目已保留。")
    if not args.prepare_only:
        check_project(stream, marker.is_file(), {"dashboard": args.dashboard_port})
        check_project(
            team, marker.is_file(), {"frontend": args.frontend_port, "api-gateway": args.gateway_port}
        )
    folder.mkdir(parents=True, exist_ok=True)
    reference = args.frozen_daily.resolve() if args.frozen_daily else None
    expected, states = prepare(warehouse, package, folder, reference, args.signal_profile, args.alert_profile)
    if args.prepare_only:
        print(f"已准备 {expected['assets']} 个资产、{expected['rows']} 条日线。")
        return
    username, password = credentials(folder)
    if not marker.exists():
        write_new(marker, {"package_id": package, "warehouse": str(warehouse)})
    env.update(
        GUOYUAN_PACKAGE_DIR=str(warehouse),
        GUOYUAN_AUTH_ADMIN_USERNAME=username,
        GUOYUAN_AUTH_ADMIN_PASSWORD=password,
    )
    build = "--no-build" if args.no_build else "--build"
    compose(stream, env, "up", "-d", build, "--wait", "--wait-timeout", "300")
    compose(team, env, "up", "-d", build, "--wait", "--wait-timeout", "600", "frontend", team=True)
    compose(stream, env, "run", "--no-deps", "--rm", "replay")
    wait_for_replay(args.dashboard_port, expected, states)
    report = verify(args.frontend_port, username, password, require_research=True)
    require(report["rows"] == expected["rows"], "Incorrect workbench snapshot")
    print(json.dumps(report, indent=2))
    print(f"工作台 http://127.0.0.1:{args.frontend_port}/features")
    print(f"回放流接口 http://127.0.0.1:{args.dashboard_port}/api/stream/health")


if __name__ == "__main__":
    main()
