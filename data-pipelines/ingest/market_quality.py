import argparse
import csv
from collections import Counter
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from tempfile import TemporaryDirectory

from dim_asset import clean_catalog

NIKKEI_CODE = "N225.GI"
NIKKEI_FILE = "日经225.csv"
NIKKEI_CLOSED_DAYS = (
    Path(__file__).resolve().parents[1] / "cleaning" / "目标资产价格变量" / "patches" / "nikkei_closed_days.csv"
)
REPORT_FILE = "market_quality.csv"
REPORT_COLUMNS = ("wind_code", "source_file", "source_line", "date", "value", "action", "reason", "reference_value")


def read_observations(path, measure):
    observations = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        if reader.fieldnames != ["date", measure]:
            raise ValueError(f"{path}:1 行情表头应为 date,{measure}")
        for row in reader:
            try:
                if None in row or None in row.values():
                    raise ValueError("列数与表头不一致")
                day = date.fromisoformat(row["date"])
                if day.isoformat() != row["date"]:
                    raise ValueError("日期须为 YYYY-MM-DD")
                value = Decimal(row[measure])
                if not value.is_finite():
                    raise ValueError("观测值须为有限数值")
                if day in observations:
                    raise ValueError(f"重复日期 {day}")
            except (InvalidOperation, ValueError) as error:
                raise ValueError(f"{path}:{reader.line_num} {error}") from None
            observations[day] = (reader.line_num, row[measure])
    return observations


def flag_observation(code, calendar, day, value, nikkei_closed):
    if code == NIKKEI_CODE and day in nikkei_closed:
        if Decimal(value) == nikkei_closed[day]:
            return "exclude", "nikkei_holiday_carry_forward"
        return "review", "nikkei_holiday_value_changed"
    if code == "EURUSD.FX" and day < date(1999, 1, 1):
        return "review", "pre_euro_launch"
    if code == "CL00.NYM" and Decimal(value) < 0:
        return "keep", "negative_wti_source_value"
    if day.weekday() < 5 or calendar == "ALL_DAYS":
        return None
    if code == NIKKEI_CODE and day.weekday() == 5 and day < date(1989, 2, 1):
        return "review", "historical_saturday_price_unverified"
    if calendar == "CHINABOND_PUBLICATION" and day < date(2006, 3, 1):
        return "review", "before_public_chinabond_history"
    if calendar in {"CHINABOND_PUBLICATION", "SERIES_PUBLICATION"}:
        return "keep", "weekend_publication_date"
    return "review", "weekend_exchange_observation"


def read_nikkei_reference(path):
    if path is None:
        return {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        if reader.fieldnames not in (["observation_date", "NIKKEI225"], ["DATE", "NIKKEI225"]):
            raise ValueError(f"{path}:1 需要 FRED NIKKEI225 CSV")
        date_column = reader.fieldnames[0]
        closes = {}
        for row in reader:
            try:
                day = date.fromisoformat(row[date_column])
                raw_close = row["NIKKEI225"]
                close = None if raw_close in ("", ".") else Decimal(raw_close)
                if day in closes or (close is not None and not close.is_finite()):
                    raise ValueError("日期重复或收盘值无效")
            except (TypeError, ValueError, InvalidOperation) as error:
                raise ValueError(f"{path}:{reader.line_num} {error}") from None
            closes[day] = close
        return closes


def audit(source_dir, output_dir, nikkei_reference):
    catalog, _ = clean_catalog(source_dir / "代码对照.csv")
    reference = read_nikkei_reference(nikkei_reference)
    with NIKKEI_CLOSED_DAYS.open(encoding="utf-8", newline="") as stream:
        nikkei_closed = {date.fromisoformat(row["date"]): Decimal(row["close"]) for row in csv.DictReader(stream)}

    for name in (NIKKEI_FILE, REPORT_FILE):
        if (source_dir / name).resolve() == (output_dir / name).resolve():
            raise ValueError("请为核查结果指定单独的输出目录")
    output_dir.mkdir(parents=True, exist_ok=True)
    counts = Counter()
    with TemporaryDirectory(dir=output_dir) as scratch:
        staging = Path(scratch)
        with (staging / REPORT_FILE).open("w", encoding="utf-8", newline="") as report:
            writer = csv.writer(report)
            writer.writerow(REPORT_COLUMNS)
            for asset in catalog:
                code = asset["wind_code"]
                filename = f"{asset['name']}.csv"
                measure = asset["measure"]
                observations = read_observations(source_dir / filename, measure)
                days = sorted(observations)
                if (len(days) != asset["row_count"] or days[0].isoformat() != asset["start_date"]
                        or days[-1].isoformat() != asset["end_date"]):
                    raise ValueError(f"{filename} 的条数或日期范围与代码对照不符")
                counts["input"] += len(days)
                retained = []
                for day in days:
                    line, value = observations[day]
                    flag = flag_observation(code, asset["calendar"], day, value, nikkei_closed)
                    if flag:
                        action, reason = flag
                        writer.writerow((code, filename, line, day, value, action, reason, ""))
                        counts[action] += 1
                        if action == "exclude":
                            continue
                    if code == NIKKEI_CODE:
                        retained.append((day, value))
                        if day in reference and reference[day] != Decimal(value):
                            close = reference[day]
                            reason = "nikkei_reference_missing" if close is None else "nikkei_reference_close_differs"
                            writer.writerow((code, filename, line, day, value, "review", reason, close))
                            counts["review"] += 1
                if code == NIKKEI_CODE:
                    with (staging / NIKKEI_FILE).open("w", encoding="utf-8", newline="") as cleaned:
                        daily = csv.writer(cleaned)
                        daily.writerow(("date", measure))
                        daily.writerows(retained)
                if asset["calendar"] == "ALL_DAYS":
                    day = days[0]
                    while day < days[-1]:
                        if day not in observations:
                            writer.writerow((code, filename, "", day, "", "review", "missing_calendar_day", ""))
                            counts["review"] += 1
                        day += timedelta(days=1)
        for file in staging.iterdir():
            file.replace(output_dir / file.name)
    return counts


def main():
    parser = argparse.ArgumentParser(description="核查行情日期与原件，生成日经 225 清洗结果及质量清单")
    parser.add_argument("--source-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--nikkei-reference", type=Path, help="可选的 FRED NIKKEI225 CSV，用于收盘价核对")
    args = parser.parse_args()
    try:
        counts = audit(args.source_dir, args.output_dir, args.nikkei_reference)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"核查失败：{error}\n")
    print(f"核查 {counts['input']} 行，排除 {counts['exclude']} 行，保留标记 {counts['keep']} 行，"
          f"待核对 {counts['review']} 项。{args.output_dir}")


if __name__ == "__main__":
    main()
