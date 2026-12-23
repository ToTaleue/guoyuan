"""Local operator tool. Listing only affects discovery. Existing calculations and snapshots remain readable."""

import argparse
import re
import subprocess
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Explicit stream Compose project")
    parser.add_argument("action", choices=["list", "publish", "retire"])
    parser.add_argument("--version")
    parser.add_argument("--key")
    args = parser.parse_args()
    if not re.fullmatch("[a-z0-9][a-z0-9_-]+", args.project):
        parser.error("Invalid Compose project")
    if args.version and not re.fullmatch("[a-z0-9/-]{1,128}", args.version):
        parser.error("Invalid version")
    if args.key and not re.fullmatch("[a-z0-9_]{1,64}", args.key):
        parser.error("Invalid key")
    where = " WHERE 1=1"
    if args.version:
        where += f" AND version_id='{args.version}'"
    if args.key:
        where += f" AND feature_key='{args.key}'"
    sql = "SELECT version_id,feature_key,listed,updated_at FROM feature_definition" + where
    if args.action != "list":
        if not args.version or not args.key:
            parser.error("Specify one --version and --key to change listing status")
        sql = f"UPDATE feature_definition SET listed={int(args.action == 'publish')}" + where + "; " + sql
    command = [
        "docker",
        "compose",
        "-p",
        args.project,
        "-f",
        str(Path(__file__).resolve().parents[1] / "docker-compose.stream.yml"),
        "exec",
        "-T",
        "mysql",
        "sh",
        "-ec",
        (
            "MYSQL_PWD=$(cat /alerts/alerts_mysql) exec mysql --protocol=TCP -h127.0.0.1 "
            '-ualert_service -Dguoyuan_alerts --batch --raw -e "$1"'
        ),
        "catalog",
        sql,
    ]
    output = subprocess.check_output(command, timeout=30).decode("utf8").strip()
    if len(output.splitlines()) < 2:
        raise SystemExit("No matching feature")
    print(output)


if __name__ == "__main__":
    main()
