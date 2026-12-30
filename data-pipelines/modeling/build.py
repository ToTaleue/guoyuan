# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pyarrow==26.0.1", "tzdata==2026.6"]
# ///

"""Fit daily state models or replay frozen ones against an audited task-one snapshot."""

import argparse
import csv
import json
import sys
from datetime import date
from pathlib import Path

from regime.batch import build, dws_groups
from regime.features import daily
from regime.inputs import audited_csv, dwd_export, packaged_market, staged_batch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ingest.warehouse import Warehouse


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--warehouse", type=Path, help="History package directory containing manifest.json")
    choice.add_argument("--batch-dir", type=Path, help="market_daily v1 directory with manifest.json")
    choice.add_argument(
        "--cleaned-dir", type=Path, help="Directory containing dim_asset.csv and market/market_quality.csv"
    )
    choice.add_argument("--dwd-file", type=Path, help="Resolved dwd_asset_daily Parquet snapshot")
    choice.add_argument(
        "--dws-file", type=Path, help="Precomputed dws_asset_daily Parquet ordered by asset and date"
    )
    parser.add_argument("--market-dir", type=Path, help="Original CSV directory, required with --cleaned-dir")
    parser.add_argument(
        "--asset-dictionary", type=Path, help="Exported dim_asset with numeric IDs, required with --dwd-file"
    )
    parser.add_argument(
        "--indicators", type=Path, help="Directory with audited indicator catalog, values and quality"
    )
    parser.add_argument("--train-end", type=date.fromisoformat, default=date(2023, 12, 31))
    parser.add_argument("--validation-end", type=date.fromisoformat, default=date(2024, 12, 31))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--models", type=Path, help="Reuse frozen models.json instead of fitting")
    mode.add_argument("--equity-signals", action="store_true", help="Fit volatility-scaled four-index models")
    parser.add_argument("--rules", type=Path, help="JSON overrides for historical alert candidates")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.warehouse and args.indicators:
        parser.error("--warehouse already includes indicator observations")
    if bool(args.cleaned_dir) != bool(args.market_dir):
        parser.error("--cleaned-dir and --market-dir must be provided together")
    if bool(args.dwd_file) != bool(args.asset_dictionary):
        parser.error("--dwd-file and --asset-dictionary must be provided together")
    warehouse = None
    try:
        if args.dws_file:
            groups, source = dws_groups(args.dws_file), "dws_asset_daily"
        else:
            if args.warehouse:
                warehouse = Warehouse(args.warehouse)
                inputs, source = packaged_market(warehouse), "warehouse"
            elif args.batch_dir:
                inputs, source = staged_batch(args.batch_dir), "market_daily_v1"
            elif args.cleaned_dir:
                inputs, source = audited_csv(args.cleaned_dir, args.market_dir), "audited_csv"
            else:
                inputs, source = dwd_export(args.dwd_file, args.asset_dictionary), "dwd_asset_daily"
            groups = (list(daily(series)) for series in inputs)
        settings = {}
        for key, path in (("options", args.rules), ("frozen", args.models)):
            if path is not None:
                settings[key] = json.loads(path.read_text(encoding="utf-8-sig"))
                if not isinstance(settings[key], dict):
                    raise ValueError(f"{path}: expected a JSON object")
        report = build(
            groups,
            args.output,
            source=source,
            warehouse=warehouse,
            indicators=args.indicators,
            train_end=args.train_end,
            validation_end=args.validation_end,
            equity_signals=args.equity_signals,
            **settings,
        )
    except (OSError, ValueError, KeyError, TypeError, ArithmeticError, csv.Error) as exc:
        parser.exit(1, f"Build failed: {exc}\n")
    print(
        json.dumps(
            {"assets": len(report["assets"]), "models": report["model_count"], "totals": report["totals"]},
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
