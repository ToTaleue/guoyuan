import argparse
import csv
import re
from collections import Counter, defaultdict
from contextlib import ExitStack
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from posixpath import normpath
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[3]
TURNOVER = "商品期货日成交额.xlsx"
ANONYMOUS = "指标集1_数据.xlsx"
XML = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
CELL_REF = re.compile(r"([A-Z]+)([1-9][0-9]*)")
TEXT_CELLS = {"s", "str", "inlineStr"}
NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?")
SOURCE = ("source_file_id", "source_sheet", "source_row", "source_column")
COUNTS = ("blank", "accepted", "merged", "rejected", "conflict")
FIRST_DAY = date(1900, 1, 1)
LAST_DAY = date(2299, 12, 31)


def read_cell(cell, strings):
    kind = cell.get("t", "n")
    raw = cell.findtext(XML + "v", "")
    if kind == "inlineStr":
        raw = "".join(node.text or "" for node in cell.iter(XML + "t"))
    elif kind == "s" and raw:
        raw = strings[int(raw)]
    formula = cell.find(XML + "f")
    if formula is not None:
        return "formula", "=" + (formula.text or "")
    return kind, raw


def read_workbook(book):
    strings = []
    if "xl/sharedStrings.xml" in book.namelist():
        shared = ET.fromstring(book.read("xl/sharedStrings.xml"))
        strings = ["".join(node.text or "" for node in item.iter(XML + "t")) for item in shared]
    metadata = ET.fromstring(book.read("xl/workbook.xml"))
    settings = metadata.find(XML + "workbookPr")
    date1904 = settings is not None and settings.get("date1904") in ("1", "true")
    rels = ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))
    targets = {rel.get("Id"): rel.get("Target") for rel in rels if rel.get("Type", "").endswith("/worksheet")}
    for worksheet in metadata.findall(f"{XML}sheets/{XML}sheet"):
        name = worksheet.attrib["name"]
        target = targets[worksheet.attrib[REL_ID]]
        member = target.lstrip("/") if target.startswith("/") else normpath("xl/" + target)
        sheet = ET.fromstring(book.read(member))
        rows = []
        for row in sheet.findall(f"{XML}sheetData/{XML}row"):
            row_number = int(row.attrib["r"])
            cells = {}
            for cell in row.findall(XML + "c"):
                reference = cell.attrib["r"]
                match = CELL_REF.fullmatch(reference)
                if match is None or int(match[2]) != row_number or match[1] in cells:
                    raise ValueError(f"{name}!{reference} 的单元格坐标无效或重复")
                cells[match[1]] = read_cell(cell, strings)
            if any(raw.strip() for _, raw in cells.values()):
                rows.append((row_number, cells))
        yield name, date1904, rows


def observation_day(kind, raw, date1904):
    if kind == "n" and NUMBER.fullmatch(raw):
        serial = Decimal(raw)
        epoch = date(1904, 1, 1) if date1904 else date(1899, 12, 30)
        if not date1904 and serial <= 60:
            if serial == 60:
                raise ValueError("invalid_date")
            epoch = date(1899, 12, 31)
        minimum = max(0, (FIRST_DAY - epoch).days)
        maximum = (LAST_DAY - epoch).days
        if minimum <= serial <= maximum and serial == serial.to_integral_value():
            return epoch + timedelta(days=int(serial))
    if kind == "d" and re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.0+)?)?", raw):
        day = date.fromisoformat(raw[:10])
        if FIRST_DAY <= day <= LAST_DAY:
            return day
    raise ValueError("invalid_date")


def observation_value(kind, raw):
    if kind in TEXT_CELLS:
        raw = raw.strip()
    if (kind != "n" and kind not in TEXT_CELLS) or not NUMBER.fullmatch(raw):
        raise ValueError("invalid_numeric_cell")
    try:
        value = Decimal(raw)
    except InvalidOperation:
        raise ValueError("invalid_numeric_cell") from None
    if not value:
        return Decimal(0)
    digits = value.as_tuple().digits
    significant_digits = len("".join(map(str, digits)).rstrip("0"))
    if value.adjusted() >= 18 or significant_digits - 1 - value.adjusted() > 20:
        raise ValueError("exceeds_decimal_38_20")
    return value


def series_columns(filename, sheet, header):
    if header.get("A", ("", ""))[1] != "日期":
        raise ValueError(f"{filename}/{sheet} 缺少 A1 日期表头")
    headers = {col: raw for col, (_, raw) in header.items() if col != "A" and raw.strip()}
    if filename == TURNOVER:
        if sheet != "Sheet1" or headers != {"B": "成交额（万亿元）"}:
            raise ValueError(f"{filename}/{sheet} 成交额表头与预期不符")
        return [("B", "commodity_futures_turnover", "全市场商品期货成交额", "daily", "万亿元")]
    numbers = [int(label[2:]) for label in headers.values() if re.fullmatch(r"序列[1-9][0-9]*", label)]
    if (not re.fullmatch(r"X[0-9]{2}", sheet) or not headers or len(numbers) != len(headers)
            or len(set(numbers)) != len(numbers)):
        raise ValueError(f"{filename}/{sheet} 脱敏序列表头与预期不符")
    return [(col, f"{sheet}/{label}", f"{sheet}/{label}", "", "") for col, label in headers.items()]


def clean_sheet(filename, file_id, sheet, date1904, rows, writers):
    if not rows or rows[0][0] != 1:
        raise ValueError(f"{filename}/{sheet} 缺少首行表头")
    series = series_columns(filename, sheet, rows[0][1])
    columns = {"A"} | {col for col, *_ in series}
    dated_rows = []
    for row_number, cells in rows[1:]:
        if any(raw.strip() for col, (_, raw) in cells.items() if col not in columns):
            raise ValueError(f"{filename}/{sheet} 第 {row_number} 行有未登记的值列")
        kind, raw_date = cells.get("A", ("", ""))
        try:
            day = observation_day(kind, raw_date, date1904)
        except (ValueError, InvalidOperation):
            day = None
        dated_rows.append((row_number, cells, raw_date, day))

    totals = Counter()
    for col, code, name, frequency, unit in series:
        writers["indicator_catalog"].writerow((code, name, frequency, unit))
        counts = Counter()
        observations = defaultdict(list)
        numeric_text = 0
        for row_number, cells, raw_date, day in dated_rows:
            kind, raw = cells.get(col, ("", ""))
            if not raw.strip():
                counts["blank"] += 1
                continue
            try:
                if day is None:
                    raise ValueError("invalid_date")
                value = observation_value(kind, raw)
            except ValueError as error:
                counts["rejected"] += 1
                writers["indicator_issues"].writerow((
                    code, filename, file_id, sheet, row_number, col, raw_date, raw, "rejected", str(error),
                ))
                continue
            numeric_text += kind in TEXT_CELLS
            observations[day].append((row_number, raw_date, raw, value))

        accepted_days = []
        zero_count = 0
        for day, candidates in sorted(observations.items()):
            first_row, _, _, first_value = candidates[0]
            if any(value != first_value for _, _, _, value in candidates):
                action, reason = "conflict", "same_key_different_value"
                affected = candidates
            else:
                accepted_days.append(day)
                zero_count += first_value == 0
                counts["accepted"] += 1
                writers["indicator_observations"].writerow((
                    code, day, format(first_value, "f"), "", file_id, sheet, first_row, col,
                ))
                action, reason = "merged", "same_key_same_value"
                affected = candidates[1:]
            counts[action] += len(affected)
            for row_number, raw_date, raw, _ in affected:
                writers["indicator_issues"].writerow((
                    code, filename, file_id, sheet, row_number, col, raw_date, raw, action, reason,
                ))

        writers["indicator_quality"].writerow((
            code, filename, file_id, sheet, col, len(dated_rows), *(counts[k] for k in COUNTS), numeric_text, zero_count,
            min(accepted_days, default=""), max(accepted_days, default=""),
        ))
        totals.update(counts)
    return totals


def clean(source_dir, output_dir):
    headers = {
        "indicator_catalog": ("indicator_code", "name", "frequency", "unit"),
        "indicator_observations": ("indicator_code", "observation_date", "value", "available_at", *SOURCE),
        "indicator_quality": ("indicator_code", "source_file", "source_file_id", "source_sheet", "source_column",
                              "input_cells", *COUNTS, "numeric_text", "zero_count", "first_observation", "last_observation"),
        "indicator_issues": ("indicator_code", "source_file", *SOURCE, "source_date", "raw_value", "action", "reason"),
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    totals = {}
    with TemporaryDirectory(dir=output_dir) as scratch:
        staging = Path(scratch)
        with ExitStack() as stack:
            writers = {}
            for name, header in headers.items():
                stream = stack.enter_context((staging / f"{name}.csv").open("w", encoding="utf-8", newline=""))
                writers[name] = csv.writer(stream)
                writers[name].writerow(header)
            for filename in (TURNOVER, ANONYMOUS):
                path = source_dir / filename
                payload = path.read_bytes()
                file_id = sha256(payload).hexdigest()
                counts = Counter()
                with ZipFile(BytesIO(payload)) as book:
                    for sheet, date1904, rows in read_workbook(book):
                        counts.update(clean_sheet(filename, file_id, sheet, date1904, rows, writers))
                totals[filename] = counts
        for product in staging.iterdir():
            product.replace(output_dir / product.name)
    return totals


def main():
    parser = argparse.ArgumentParser(description="清洗指标 Excel，输出指标序列、观测值和质量报告")
    parser.add_argument("--source-dir", type=Path, default=ROOT / "data")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "cleaned-data" / "indicators")
    args = parser.parse_args()
    for filename, counts in clean(args.source_dir, args.output_dir).items():
        print(filename, f"input_cells={sum(counts.values())}", *(f"{key}={counts[key]}" for key in COUNTS))


if __name__ == "__main__":
    main()
