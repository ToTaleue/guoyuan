# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5","pyarrow==26.0.1","tzdata==2026.6"]
# ///
"""Freeze on 2010-2024 only. Run the separate audit command on all available dates."""

import argparse
import json
from pathlib import Path

from evaluation import audit
from risk import DESIGNS, load
from validation import BUDGETS, freeze


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    fit = commands.add_parser("freeze", help="Use only the single-asset DWS through 2024")
    fit.add_argument("--daily-file", type=Path, required=True)
    fit.add_argument("--design", choices=DESIGNS, default="base", help="Optional tail-response terms")
    fit.add_argument("--persistent", action="store_true", help="Calibrate and freeze reminder settings")
    fit.add_argument("--discovery", action="store_true", help="Add calibrated first alerts and reminders")
    run = commands.add_parser("audit", help="Read the locked rule and verify the legacy baseline")
    run.add_argument("--daily-dir", type=Path, required=True)
    run.add_argument("--rule-dir", type=Path, required=True)
    run.add_argument("--profile", choices=(*BUDGETS, "persistent", "discovery"), default="balanced")
    later = commands.add_parser("forward", help="Score new dates only, retaining the frozen discovery model")
    later.add_argument("--reference", type=Path, required=True, help="Original prepared workbench")
    later.add_argument("--daily-dir", type=Path, required=True, help="Full daily snapshot including new dates")
    for sub in (fit, run, later):
        sub.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "freeze":
        summary = freeze(
            load(args.daily_file), args.output, design_name=args.design,
            persistent=args.persistent, discovery=args.discovery,
        )
        print(
            json.dumps(
                {
                    "sha256": summary["sha256"],
                    "profiles": {name: summary[name]["alerts"]["pooled"] for name in BUDGETS},
                },
                indent=2,
            )
        )
    elif args.command == "forward":
        from forward_check import forward

        result = forward(args.reference, args.daily_dir)
        with args.output.open("x", encoding="utf8") as out:
            json.dump(result, out, indent=2, allow_nan=False)
        print(json.dumps(result, indent=2))
    else:
        series = load(args.daily_dir / "dws_asset_daily.parquet", through=None)
        report = audit(series, args.daily_dir, args.rule_dir, args.profile, args.output)
        print(json.dumps({k: v for k, v in report.items() if k not in ("by_asset", "by_measure")}, indent=2))


if __name__ == "__main__":
    main()
