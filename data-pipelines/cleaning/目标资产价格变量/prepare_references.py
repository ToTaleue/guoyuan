import argparse
import csv
import re
from datetime import date
from pathlib import Path

FRED_START = "1979-12-28"
PERIOD_END = "2026-04-30"
FRED_ROW = re.compile(r"#(\d{4}-\d{2}-\d{2})\|\s*(\.|\d+(?:\.\d+)?)")
CHINABOND_ROW = re.compile(r"<td>(\d{4}-\d{2}-\d{2})</td>((?:\s*<td>[^<]*</td>){8})")
HTML_CELL = re.compile(r"<td>([^<]*)</td>")


def parse_slash_date(value):
    return date(*map(int, value.split("/")))


def nikkei_rows(path):
    text = path.read_text(encoding="utf-8", errors="replace")
    return {day: value for day, value in FRED_ROW.findall(text) if FRED_START <= day <= PERIOD_END}


def holiday_rows(path):
    with path.open(encoding="cp932", newline="") as stream:
        reader = csv.reader(stream)
        next(reader)
        rows = [(parse_slash_date(day).isoformat(), name) for day, name in reader]
    return {day: name for day, name in rows if FRED_START <= day <= PERIOD_END}


def japanese_10y_rows(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream)
        next(reader)
        next(reader)
        return {parse_slash_date(row[0]).isoformat(): row[10] for row in reader if row and row[10] != "-"}


def chinabond_10y_rows(paths):
    rows = {}
    for path in paths:
        text = path.read_text(encoding="utf-8", errors="replace")
        for day, cells in CHINABOND_ROW.findall(text):
            value = HTML_CELL.findall(cells)[6].strip()
            if value:
                rows[day] = value
    return rows


def select_weekends(reference, market_path):
    with market_path.open(encoding="utf-8-sig", newline="") as stream:
        dates = [row["date"] for row in csv.DictReader(stream)]
    return {day: reference[day] for day in dates if day in reference and date.fromisoformat(day).weekday() >= 5}


def write_csv(path, header, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(sorted(rows.items()))


def main():
    parser = argparse.ArgumentParser(description="从已下载的来源文件提取本次清洗的参考数据")
    parser.add_argument("--source-dir", type=Path, required=True, help="赛题行情原件目录")
    parser.add_argument("--fred-data", type=Path, required=True, help="FRED NIKKEI225 数据列表页面")
    parser.add_argument("--japan-holidays", type=Path, required=True, help="日本内阁府 syukujitsu.csv")
    parser.add_argument("--japan-yields", type=Path, required=True, help="日本财务省 jgbcme_all.csv")
    parser.add_argument("--chinabond-history", type=Path, nargs="+", required=True, help="中债 10 年期历史查询页面")
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()

    nikkei = nikkei_rows(args.fred_data)
    holidays = holiday_rows(args.japan_holidays)
    japanese_yields = select_weekends(japanese_10y_rows(args.japan_yields), args.source_dir / "日本10年期国债收益率.csv")
    chinese_yields = select_weekends(chinabond_10y_rows(args.chinabond_history), args.source_dir / "中国10年国债收益率.csv")
    if not (FRED_START in nikkei and PERIOD_END in nikkei and holidays and japanese_yields and chinese_yields):
        parser.error("参考数据为空或日经参考序列缺少本次核查使用的起止日期")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    write_csv(args.output_dir / "nikkei_reference.csv", ("observation_date", "NIKKEI225"), nikkei)
    write_csv(args.output_dir / "japan_public_holidays.csv", ("date", "holiday"), holidays)
    write_csv(args.output_dir / "japan_10y_weekends.csv", ("date", "yield"), japanese_yields)
    write_csv(args.output_dir / "chinabond_10y_weekends.csv", ("date", "yield"), chinese_yields)


if __name__ == "__main__":
    main()
