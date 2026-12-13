import argparse
import csv
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

SOURCE_COLUMNS = {
    "大类": "asset_class",
    "名称": "name",
    "Wind代码": "wind_code",
    "字段": "measure",
    "交易日历": "calendar",
    "起始": "start_date",
    "结束": "end_date",
    "条数": "row_count",
    "备注": "note",
}
CALENDARS = {
    "上交所交易日": "SSE",
    "深交所交易日": "SZSE",
    "中证指数交易日": "CSI",
    "中债公布日": "CHINABOND_PUBLICATION",
    "该序列实际公布日": "SERIES_PUBLICATION",
    "Days=Alldays;Fill=Blank": "ALL_DAYS",
}
WIND_CALENDARS = ("COMEX", "DCE", "EUREX", "HKEX", "IPE", "LSE", "NASDAQ", "NYSE", "NYMEX", "SHFE", "TSE")
CALENDARS.update({f"TradingCalendar={code};Fill=Blank": code for code in WIND_CALENDARS})


INDEX_CODES = {
    "000300.SH", "000688.SH", "000852.SH", "000905.SH", "000922.CSI", "399006.SZ",
    "HSI.HI", "HSTECH.HI", "891800.MI", "N225.GI", "SPX.GI", "SX5E.DF", "NDX.GI",
    "FTSE.GI", "DJI.GI", "NH0700.NHF", "BDI.GI", "USDX.FX",
}
CLOSE_UNITS = {
    **dict.fromkeys(INDEX_CODES, "index_points"),
    "B00.IPE": "usd_per_barrel",
    "CL00.NYM": "usd_per_barrel",
    "NG00.NYM": "usd_per_mmbtu",
    "GC.CMX": "usd_per_troy_ounce",
    "SI.CMX": "usd_per_troy_ounce",
    "SPTAUUSDOZ.IDC": "usd_per_troy_ounce",
    "HG.CMX": "usd_per_pound",
    "M.DCE": "cny_per_metric_ton",
    "EURUSD.FX": "usd_per_eur",
    "AUDUSD.FX": "usd_per_aud",
    "USDJPY.FX": "jpy_per_usd",
    "USDCNH.FX": "cnh_per_usd",
    "BTCUSDT.BIN": "usdt_per_btc",
}
OUTPUT_COLUMNS = list(SOURCE_COLUMNS.values())
OUTPUT_COLUMNS.insert(OUTPUT_COLUMNS.index("measure") + 1, "unit")


def clean_catalog(source):
    rows, skipped = [], []
    seen_codes = set()
    with source.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        expected = SOURCE_COLUMNS.keys() | {"状态"}
        header = reader.fieldnames or []
        if len(header) != len(expected) or set(header) != expected:
            raise ValueError(f"{source}:1 表头与代码对照约定不符 {header!r}")
        for record in reader:
            try:
                if None in record or any(value is None for value in record.values()):
                    raise ValueError("列数与表头不一致")
                status = record["状态"].strip()
                if status == "缺失":
                    skipped.append((reader.line_num, record["名称"].strip()))
                    continue
                if status != "ok":
                    raise ValueError(f"未知状态 {status!r}")
                row = normalize(record)
                code = row["wind_code"]
                if code in seen_codes:
                    raise ValueError(f"Wind代码重复 {code!r}")
                seen_codes.add(code)
                rows.append(row)
            except ValueError as error:
                raise ValueError(f"{source}:{reader.line_num} {error}") from None
    return rows, skipped


def normalize(record):
    row = {field: record[column].strip() for column, field in SOURCE_COLUMNS.items()}
    for column, field in SOURCE_COLUMNS.items():
        if field != "note" and not row[field]:
            raise ValueError(f"{column}为空")
    row["wind_code"] = row["wind_code"].upper()
    row["measure"] = row["measure"].lower()
    if row["measure"] not in {"close", "yield"}:
        raise ValueError(f"未知观测字段 {row['measure']!r}")
    unit = "percent" if row["measure"] == "yield" else CLOSE_UNITS.get(row["wind_code"])
    if unit is None:
        raise ValueError(f"未定义报价单位 {row['wind_code']!r}")
    row["unit"] = unit
    calendar = row["calendar"]
    if calendar not in CALENDARS:
        raise ValueError(f"未知交易日历 {calendar!r}")
    row["calendar"] = CALENDARS[calendar]
    for column, field in (("起始", "start_date"), ("结束", "end_date")):
        value = row[field]
        try:
            if date.fromisoformat(value).isoformat() != value:
                raise ValueError()
        except ValueError:
            raise ValueError(f"{column}须为 YYYY-MM-DD 格式的有效日期，实际为 {value!r}") from None
    if row["start_date"] > row["end_date"]:
        raise ValueError("起始日期晚于结束日期")
    count = row["row_count"]
    if not count.isascii() or not count.isdecimal() or not 0 < int(count) < 2**64:
        raise ValueError(f"条数须为正整数且在 BIGINT UNSIGNED 范围内，实际为 {count!r}")
    row["row_count"] = int(count)
    return row


def write_catalog(path, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=OUTPUT_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description="清洗代码对照并生成 dim_asset CSV")
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("请为清洗结果指定单独的输出路径")

    try:
        rows, skipped = clean_catalog(args.source)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=args.output.parent) as scratch:
            staged = Path(scratch) / "dim_asset.csv"
            write_catalog(staged, rows)
            staged.replace(args.output)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"清洗失败：{error}\n")

    for line, name in skipped:
        print(f"跳过缺失记录 {args.source}:{line} {name}")
    print(f"读入 {len(rows) + len(skipped)} 条，输出 {len(rows)} 条，跳过 {len(skipped)} 条。{args.output}")


if __name__ == "__main__":
    main()
