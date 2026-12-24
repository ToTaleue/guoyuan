"""Local operator tool. Listing only affects discovery. Existing calculations and snapshots remain readable."""

import argparse
import re
import subprocess
from pathlib import Path


def text_value(value):
    # Hex literals keep the same meaning under all MySQL quoting modes.
    return "CONVERT(X'" + value.encode("utf8").hex() + "' USING utf8mb4)"


def statement(args):
    if not re.fullmatch("[a-z0-9][a-z0-9_-]+", args.project):
        raise ValueError("Invalid Compose project")
    if args.version is not None and not re.fullmatch("[a-z0-9/-]{1,128}", args.version):
        raise ValueError("Invalid version")
    if args.key is not None and not re.fullmatch("[a-z0-9_]{1,64}", args.key):
        raise ValueError("Invalid key")
    where = " WHERE 1=1"
    if args.version:
        where += f" AND version_id='{args.version}'"
    if args.key:
        where += f" AND feature_key='{args.key}'"
    if args.action == "history":
        return (
            "SELECT version_id,feature_key,revision,was_listed,now_listed,changed_at,actor,reason,"
            "definition_checksum FROM feature_listing_change" + where + " ORDER BY change_id DESC LIMIT 100"
        )
    if args.action == "list":
        return (
            "SELECT version_id,feature_key,listed,COALESCE(c.revision,0) AS revision,updated_at,checksum "
            "FROM feature_definition LEFT JOIN (SELECT version_id,feature_key,MAX(revision) AS revision "
            "FROM feature_listing_change GROUP BY version_id,feature_key) c USING(version_id,feature_key)"
            + where + " ORDER BY version_id,sort_index"
        )
    if args.action not in ("publish", "retire") or not args.version or not args.key:
        raise ValueError("Specify one --version and --key to change listing status")
    if not args.actor.strip() or not args.actor.isprintable() or len(args.actor) > 64:
        raise ValueError("Invalid actor")
    if not args.reason.isprintable() or len(args.reason) > 256:
        raise ValueError("Invalid reason")
    if args.if_revision is not None and not 0 <= args.if_revision <= 4294967295:
        raise ValueError("Invalid revision")
    guard = "1" if args.if_revision is None else f"@revision={args.if_revision}"
    target = int(args.action == "publish")
    # Concurrent operators serialize on the immutable definition, including its first state change.
    return f"""
        START TRANSACTION;
        SET @old=NULL;
        SELECT listed INTO @old FROM feature_definition {where} FOR UPDATE;
        SET @revision=(SELECT COALESCE(MAX(revision),0) FROM feature_listing_change {where});
        SET @allowed=({guard});
        INSERT INTO feature_listing_change
          (version_id,feature_key,revision,definition_checksum,was_listed,now_listed,actor,reason)
          SELECT version_id,feature_key,@revision+1,checksum,listed,{target},
                 {text_value(args.actor)},{text_value(args.reason)}
          FROM feature_definition {where} AND @allowed AND listed<>{target};
        UPDATE feature_definition SET listed={target} {where} AND @allowed AND listed<>{target};
        SELECT version_id,feature_key,listed,@revision+(@allowed AND @old<>{target}) AS revision,
               IF(@allowed,IF(@old={target},'unchanged','updated'),'conflict') AS result
          FROM feature_definition {where};
        COMMIT;
    """


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Explicit stream Compose project")
    parser.add_argument("action", choices=["list", "history", "publish", "retire"])
    parser.add_argument("--version")
    parser.add_argument("--key")
    parser.add_argument("--actor", default="local", help="Operator label for the local audit trail")
    parser.add_argument("--reason", default="")
    parser.add_argument("--if-revision", type=int, help="Reject a stale listing change")
    args = parser.parse_args()
    try:
        sql = statement(args)
    except ValueError as error:
        parser.error(str(error))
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
            '-ualert_service -Dguoyuan_alerts --default-character-set=utf8mb4 --batch --raw -e "$1"'
        ),
        "catalog",
        sql,
    ]
    output = subprocess.check_output(command, timeout=30).decode("utf8").strip()
    if args.action == "history" and len(output.splitlines()) < 2:
        print("No listing changes")
        return
    if output.endswith("\tconflict"):
        raise SystemExit("Listing revision changed. Refresh with list before retrying.")
    if len(output.splitlines()) < 2:
        raise SystemExit("No matching feature")
    print(output)


if __name__ == "__main__":
    main()
