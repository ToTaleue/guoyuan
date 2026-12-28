import argparse
import csv
from collections import Counter
from contextlib import ExitStack
from dataclasses import fields
from datetime import date
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from calendar_series import CHANGE_MEASURES, MEASURES, Series, resolve_series, split_name

ROOT = Path(__file__).resolve().parents[3]
PATCH_DIR = Path(__file__).with_name('patches')
XLSX = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
SHEET = 'Sheet1'
SOURCE_DATASET = 'economic_calendar'
HEADERS = ('IndicatorName', 'OccurDate', 'OccurTime', 'HomeCountry',
           'IndicatorFormer', 'IndicatorForecast', 'IndicatorFact')
COLUMNS = ('former', 'forecast', 'actual')
NUMBER = r'[+−-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?'
NUMERIC = re.compile(NUMBER)
TRAILING_DOT = re.compile(r'[+−-]?[0-9]+\.[0-9]+\.')
RANGE = re.compile(rf'({NUMBER})\s*[-–—~～至]\s*({NUMBER})')
NOTE = re.compile(rf'(?:修正值|修订值)?\s*({NUMBER}|持平)\s*[(（]?\s*(初值|修正前|修订前)\s*[:：]?\s*({NUMBER}|持平)\s*[)）]?')
CLOCK = re.compile(r'([01]?[0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9]))?')
STATUS = ('number', 'range', 'votes', 'blank', 'unpublished', 'placeholder', 'not_applicable', 'review')
SOURCE_FIELDS = ('source_file_id', 'source_sheet', 'source_row')
RELEASE_FIELDS = ('release_id', 'series_code', 'region_code', 'release_date', 'release_clock',
                  'observation_start', 'observation_end', 'release_stage', 'available_at', 'raw_name',
                  *(f'{col}_{field}' for col in COLUMNS for field in ('raw', 'status', 'value', 'detail')),
                  *SOURCE_FIELDS)
CATALOG_FIELDS = tuple(field.name for field in fields(Series))
OUTPUT_HEADERS = {
    'calendar_releases': RELEASE_FIELDS,
    'calendar_catalog': CATALOG_FIELDS,
    'calendar_rejects': (*SOURCE_FIELDS, *HEADERS, 'reason'),
    'calendar_value_issues': (*SOURCE_FIELDS, 'raw_name', 'source_column', 'raw_value', 'reason'),
    'calendar_value_corrections': (*SOURCE_FIELDS, 'raw_name', 'source_column', 'raw_value',
                                   'corrected_value', 'evidence_url', 'reason'),
    'calendar_unmatched': ('region_code', 'normalized_name', 'rows', 'example_raw_name', 'example_source_row'),
}


def json_text(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def workbook_rows(book):
    string_table = ET.fromstring(book.read('xl/sharedStrings.xml'))
    strings = [''.join(node.text or '' for node in item.iter(XLSX + 't')) for item in string_table]
    metadata = ET.fromstring(book.read('xl/workbook.xml'))
    sheet_names = [item.get('name') for item in metadata.findall(f'{XLSX}sheets/{XLSX}sheet')]
    if sheet_names != [SHEET]:
        raise ValueError(f'工作表与预期不符，找到 {sheet_names}')
    with book.open('xl/worksheets/sheet1.xml') as sheet:
        for _, row in ET.iterparse(sheet, events=['end']):
            if row.tag != XLSX + 'row':
                continue
            row_number = int(row.attrib['r'])
            values = {}
            for cell in row.findall(XLSX + 'c'):
                col = cell.attrib['r'].removesuffix(str(row_number))
                if len(col) != 1 or col not in 'ABCDEFG' or col in values:
                    raise ValueError(f'{SHEET}!{cell.attrib["r"]} 的列坐标无效')
                raw = cell.findtext(XLSX + 'v', '')
                if cell.get('t') == 's' and raw:
                    raw = strings[int(raw)]
                elif cell.get('t') == 'inlineStr':
                    raw = ''.join(node.text or '' for node in cell.iter(XLSX + 't'))
                if (formula := cell.find(XLSX + 'f')) is not None:
                    raw = '=' + (formula.text or '')
                values[col] = raw
            yield row_number, tuple(values.get(col, '') for col in 'ABCDEFG')
            row.clear()


def release_key(source_values):
    name, raw_date, clock, region, *_ = source_values
    if not name.strip() or not re.fullmatch(r'[0-9]+', region) or int(region) >= 2**32:
        raise ValueError('invalid_name_or_region')
    if not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[ T]00:00:00)?', raw_date):
        raise ValueError('invalid_release_date')
    day = date.fromisoformat(raw_date[:10])
    time = CLOCK.fullmatch(clock)
    if time is None:
        raise ValueError('invalid_release_clock')
    seconds = 3600 * int(time[1]) + 60 * int(time[2]) + int(time[3] or '0')
    return int(region), name, day, seconds


def read_exclusions(file_id):
    with (PATCH_DIR / 'excluded_rows.csv').open(encoding='utf-8', newline='') as stream:
        patches = [row for row in csv.DictReader(stream) if row['source_file_id'] == file_id]
    exclusions = {int(row['source_row']): row for row in patches}
    if len(exclusions) != len(patches):
        raise ValueError('排除清单包含重复行号')
    return exclusions


def verify_exclusion(patch, values):
    expected = (patch['raw_name'], patch['release_date'], patch['release_clock'], patch['region_code'],
                patch['former_raw'], patch['forecast_raw'], patch['actual_raw'])
    actual = (values[0], values[1][:10], *values[2:])
    if patch['source_sheet'] != SHEET or actual != expected:
        raise ValueError(f'{SHEET}!{patch["source_row"]} 与排除清单不符')


def read_value_corrections(file_id):
    with (PATCH_DIR / 'value_corrections.csv').open(encoding='utf-8', newline='') as stream:
        corrections = {}
        for patch in csv.DictReader(stream):
            if patch['source_file_id'] != file_id:
                continue
            key = int(patch['source_row']), patch['source_column']
            if (key in corrections or patch['source_sheet'] != SHEET or key[1] not in HEADERS[4:]
                    or not patch['evidence_url'].startswith('https://') or not patch['reason']):
                raise ValueError(f'值修正清单条目无效 {key}')
            corrections[key] = patch
    return corrections


def decimal_value(text, allow_flat=False):
    if text == '持平' and allow_flat:
        return '0'
    if TRAILING_DOT.fullmatch(text):
        text = text[:-1]
    if not NUMERIC.fullmatch(text):
        return None
    try:
        value = Decimal(text.replace('−', '-'))
    except InvalidOperation:
        return None
    if not value:
        return '0'
    digits = ''.join(map(str, value.as_tuple().digits)).rstrip('0')
    if value.adjusted() >= 18 or len(digits) - 1 - value.adjusted() > 20:
        return None
    return format(value, 'f')


def parse_value(raw, kind, allow_flat, vote_options):
    text = raw.strip()
    if kind == 'none':
        return 'not_applicable', None, {}, 'unexpected_event_value' if text else ''
    if not text:
        return 'blank', None, {}, ''
    if text == '未公布':
        return 'unpublished', None, {}, ''
    if text in {'---', '.'}:
        return 'placeholder', None, {}, ''
    if kind == 'votes':
        parts = [part.strip() for part in re.split(r'[-–—]', text)]
        if len(parts) == len(vote_options) and all(re.fullmatch(r'[0-9]{1,5}', part) and int(part) <= 65535 for part in parts):
            return 'votes', None, {'votes': dict(zip(vote_options, map(int, parts)))}, ''
        return 'review', None, {}, 'invalid_vote_counts'
    if (value := decimal_value(text, allow_flat)) is not None:
        return 'number', value, {}, ''
    if note := NOTE.fullmatch(text):
        value = decimal_value(note[1], allow_flat)
        reference = decimal_value(note[3], allow_flat)
        if value is not None and reference is not None:
            detail = {'reference_kind': 'initial' if note[2] == '初值' else 'pre_revision', 'reference_value': reference}
            return 'number', value, detail, ''
    if kind == 'number_or_range' and (interval := RANGE.fullmatch(text)):
        lower, upper = map(decimal_value, interval.groups())
        if lower is not None and upper is not None and Decimal(lower) <= Decimal(upper):
            return 'range', None, {'lower': lower, 'upper': upper}, ''
    return 'review', None, {}, 'unrecognized_value'


def clean_rows(rows, file_id, writers):
    if next(rows, None) != (1, HEADERS):
        raise ValueError(f'{SHEET} 表头与预期不符')
    counts = Counter()
    statuses = {col: Counter() for col in COLUMNS}
    exclusions = read_exclusions(file_id)
    corrections = read_value_corrections(file_id)
    catalog = {}
    seen = {}
    unmatched = Counter()
    unmatched_examples = {}
    for row_number, values in rows:
        location = (file_id, SHEET, row_number)
        counts['input'] += 1
        if patch := exclusions.pop(row_number, None):
            verify_exclusion(patch, values)
            counts['rejected'] += 1
            writers['calendar_rejects'].writerow((*location, *values, patch['reason']))
            continue
        try:
            region, name, release_date, clock = release_key(values)
        except ValueError as error:
            counts['rejected'] += 1
            writers['calendar_rejects'].writerow((*location, *values, str(error)))
            continue
        release_id = sha256(json_text((SOURCE_DATASET, region, name, release_date.isoformat(), clock)).encode()).hexdigest()
        raw_values = values[4:]
        if release_id in seen:
            if seen[release_id] == raw_values:
                counts['merged'] += 1
                continue
            raise ValueError(f'{SHEET}!{row_number} 发布键重复且值冲突')
        seen[release_id] = raw_values
        normalized, period_start, period_end, stage, frequency, basis = split_name(name, release_date)
        series = resolve_series(region, normalized, frequency, basis)
        if series:
            catalog.setdefault(series.series_code, series)
            counts['matched'] += 1
            if series.value_kind == 'none':
                counts['events'] += 1
        else:
            counts['unmatched'] += 1
            key = (region, normalized)
            unmatched[key] += 1
            unmatched_examples.setdefault(key, (name, row_number))
        kind = series.value_kind if series else 'number'
        options = series.vote_options if series else ()
        allow_flat = bool(series and series.measure_type in CHANGE_MEASURES)
        if series is None:
            allow_flat = any(pattern.search(normalized) for _, pattern in MEASURES)
        output = [release_id, series.series_code if series else '', region, release_date, clock,
                  period_start, period_end, stage, '', name]
        for column, source_column, raw in zip(COLUMNS, HEADERS[4:], raw_values):
            status, value, detail, issue = parse_value(raw, kind, allow_flat, options)
            if patch := corrections.pop((row_number, source_column), None):
                if status != 'review' or raw != patch['raw_value']:
                    raise ValueError(f'{SHEET}!{row_number} {source_column} 与值修正清单不符')
                status, value, detail, issue = parse_value(patch['corrected_value'], kind, allow_flat, options)
                if issue or status not in {'number', 'range', 'votes'}:
                    raise ValueError(f'{SHEET}!{row_number} {source_column} 修正值无法解析')
                writers['calendar_value_corrections'].writerow((*location, name, source_column, raw,
                        patch['corrected_value'], patch['evidence_url'], patch['reason']))
            statuses[column][status] += 1
            output.extend((raw, status, value, json_text(detail)))
            if issue:
                writers['calendar_value_issues'].writerow((*location, name, source_column, raw, issue))
        writers['calendar_releases'].writerow((*output, *location))
        counts['accepted'] += 1
    if exclusions:
        raise ValueError(f'排除清单行号在工作簿中不存在 {sorted(exclusions)}')
    if corrections:
        raise ValueError(f'值修正清单位置在工作簿中不存在 {sorted(corrections)}')
    for code in sorted(catalog):
        series = catalog[code]
        writers['calendar_catalog'].writerow([
            json_text(series.vote_options) if key == 'vote_options' else getattr(series, key) for key in CATALOG_FIELDS
        ])
    for (region, name), count in unmatched.most_common():
        writers['calendar_unmatched'].writerow((region, name, count, *unmatched_examples[(region, name)]))
    counts['series'] = len(catalog)
    if (counts['input'] != counts['accepted'] + counts['merged'] + counts['rejected']
            or counts['accepted'] != counts['matched'] + counts['unmatched']
            or any(sum(counter.values()) != counts['accepted'] for counter in statuses.values())):
        raise ValueError('清洗结果与源记录数对账失败')
    return {
        'source_file_id': file_id,
        'rows': {key: counts[key] for key in ('input', 'accepted', 'merged', 'rejected', 'matched', 'unmatched', 'events', 'series')},
        'value_status': {col: {status: counter[status] for status in STATUS} for col, counter in statuses.items()},
    }


def clean(source, output_dir):
    payload = source.read_bytes()
    file_id = sha256(payload).hexdigest()
    output_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output_dir) as temporary:
        staging = Path(temporary)
        with ZipFile(BytesIO(payload)) as book, ExitStack() as stack:
            writers = {}
            for product, header in OUTPUT_HEADERS.items():
                stream = stack.enter_context((staging / f'{product}.csv').open('w', encoding='utf-8', newline=''))
                writers[product] = csv.writer(stream)
                writers[product].writerow(header)
            quality = clean_rows(workbook_rows(book), file_id, writers)
        (staging / 'calendar_quality.json').write_text(json.dumps(quality, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        for product in staging.iterdir():
            product.replace(output_dir / product.name)
    return quality


def main():
    parser = argparse.ArgumentParser(description='清洗经济日历工作簿并输出发布明细、序列字典和质量报告')
    parser.add_argument('--source', type=Path, default=ROOT / 'data' / '日历数据.xlsx')
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'cleaned-data' / 'calendar')
    args = parser.parse_args()
    print(json.dumps(clean(args.source, args.output_dir), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
