import argparse
from decimal import Decimal
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.csv as arrow_csv
import pyarrow.parquet as parquet

from dim_asset import clean_catalog, write_catalog
from history_manifest import FORMAT_VERSION, csv_rows, digest, identifier, json_bytes, source_object_key
from market_quality import audit, read_observations

ROOT = Path(__file__).resolve().parents[2]
CLEANING = ROOT / 'data-pipelines' / 'cleaning'
UTC_TIMESTAMP = pa.timestamp('us', tz='UTC')
DECIMAL = pa.decimal128(38, 20)
MARKET_SCHEMA = pa.schema([
    ('wind_code', pa.string()), ('trade_date', pa.date32()), ('measure', pa.string()),
    ('value', pa.decimal128(24, 12)), ('source_file_id', pa.string()), ('source_line', pa.uint32()),
])
INDICATOR_TYPES = {
    'observation_date': pa.date32(), 'value': DECIMAL, 'available_at': UTC_TIMESTAMP,
    'source_row': pa.uint32(),
}
CALENDAR_TYPES = {
    **dict.fromkeys(('release_date', 'observation_start', 'observation_end'), pa.date32()),
    **dict.fromkeys(('release_clock', 'region_code', 'source_row'), pa.uint32()),
    **dict.fromkeys(('former_value', 'forecast_value', 'actual_value'), DECIMAL),
    'available_at': UTC_TIMESTAMP,
}


def artifact(package, path, rows=None):
    metadata = {'path': path.relative_to(package).as_posix(), 'sha256': digest(path), 'bytes': path.stat().st_size}
    if rows is not None:
        metadata['rows'] = rows
    return metadata


def archive_sources(source_dir, package, paths):
    sources = []
    for path in sorted(paths):
        relative = path.relative_to(source_dir)
        archived = package / 'ods' / relative
        archived.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, archived)
        info = artifact(package, archived)
        source_name = relative.as_posix()
        sources.append({**info, 'source_name': source_name,
                        'object_key': source_object_key(source_name, info['sha256'])})
    return sources


def write_audit(products, rejects):
    audit_dir = products / 'audit'
    audit_dir.mkdir(exist_ok=True)
    with (audit_dir / 'rejects.jsonl').open('wb') as stream:
        for row in rejects:
            stream.write(json_bytes(row) + b'\n')
    return audit_dir


def describe_dataset(package, fact, dimension, table, raw_paths, source_dir, counts, audit_dir):
    sources = archive_sources(source_dir, package, raw_paths)
    descriptor = {
        'dataset': fact.stem,
        'facts': artifact(package, fact, parquet.read_metadata(fact).num_rows),
        'dictionary': {'table': table, **artifact(package, dimension, sum(1 for _ in csv_rows(dimension)))},
        'sources': sources,
        'counts': counts,
        'audit': [artifact(package, file) for file in sorted(audit_dir.iterdir())],
    }
    if descriptor['facts']['rows'] != counts['accepted']:
        raise ValueError(f'{fact.name} accepted count does not match Parquet rows')
    return {**descriptor, 'batch_id': identifier({'schema_version': FORMAT_VERSION, **descriptor})}


def build_market(source_dir, package, scratch):
    market_dir = source_dir / '目标资产价格变量'
    catalog_file = market_dir / '代码对照.csv'
    catalog, missing = clean_catalog(catalog_file)
    products = package / 'dwd_asset_daily'
    products.mkdir()
    dictionary = products / 'dim_asset.csv'
    write_catalog(dictionary, catalog)
    quality_dir = scratch / 'market'
    reference = CLEANING / '目标资产价格变量' / 'reference' / 'nikkei_reference.csv'
    totals = audit(market_dir, quality_dir, reference)
    quality_path = quality_dir / 'market_quality.csv'
    rejects = [row for row in csv_rows(quality_path) if row['action'] == 'exclude']
    excluded = {(row['source_file'], int(row['source_line'])) for row in rejects}
    audit_dir = write_audit(products, rejects)
    shutil.copyfile(quality_path, audit_dir / quality_path.name)
    (audit_dir / 'catalog_exclusions.json').write_bytes(json_bytes(missing) + b'\n')
    counts = {'input': totals['input'], 'accepted': totals['input'] - totals['exclude'], 'merged': 0,
              'rejected': totals['exclude'], 'files': []}
    raw_paths = [catalog_file]
    facts = products / 'dwd_asset_daily.parquet'
    with parquet.ParquetWriter(facts, MARKET_SCHEMA, compression='zstd') as writer:
        for asset in catalog:
            path = market_dir / f"{asset['name']}.csv"
            raw_paths.append(path)
            file_id = digest(path)
            measure = asset['measure']
            observations = read_observations(path, measure)
            rows = [
                {'wind_code': asset['wind_code'], 'trade_date': day, 'measure': measure,
                 'value': Decimal(value), 'source_file_id': file_id, 'source_line': line}
                for day, (line, value) in observations.items() if (path.name, line) not in excluded
            ]
            writer.write_table(pa.Table.from_pylist(rows, schema=MARKET_SCHEMA))
            counts['files'].append({'source_file_id': file_id, 'wind_code': asset['wind_code'],
                                    'input': len(observations), 'accepted': len(rows), 'merged': 0,
                                    'rejected': len(observations) - len(rows)})
    return describe_dataset(package, facts, dictionary, 'dim_asset', raw_paths, source_dir, counts, audit_dir)


def build_workbook(source_dir, package, scratch, *, dataset, table, prefix, sources, types):
    calendar = dataset == 'dwd_calendar_release'
    directory = '日历数据' if calendar else '指标数据'
    script = 'clean_calendar.py' if calendar else 'clean_indicators.py'
    source_args = ['--source', str(source_dir / sources[0])] if calendar else ['--source-dir', str(source_dir)]
    temporary = scratch / prefix
    subprocess.run([sys.executable, str(CLEANING / directory / script), *source_args,
                    '--output-dir', str(temporary)], check=True)
    products = package / dataset
    products.mkdir()
    facts = products / f'{dataset}.parquet'
    dictionary = products / f'{table}.csv'
    shutil.copyfile(temporary / f'{prefix}_catalog.csv', dictionary)
    fact_name = 'calendar_releases' if calendar else 'indicator_observations'
    data = arrow_csv.read_csv(temporary / f'{fact_name}.csv', convert_options=arrow_csv.ConvertOptions(
        column_types=types, default_column_type=pa.string(),
    ))
    parquet.write_table(data, facts, compression='zstd')
    if calendar:
        counts = json.loads((temporary / 'calendar_quality.json').read_bytes())['rows']
        rejects = csv_rows(temporary / 'calendar_rejects.csv')
    else:
        quality = list(csv_rows(temporary / 'indicator_quality.csv'))
        fields = ('input_cells', 'blank', 'accepted', 'merged', 'rejected', 'conflict')
        counts = {field: sum(int(row[field]) for row in quality) for field in fields}
        rejects = (row for row in csv_rows(temporary / 'indicator_issues.csv') if row['action'] != 'merged')
    audit_dir = write_audit(products, rejects)
    for report in sorted(temporary.iterdir()):
        if report.stem not in {fact_name, f'{prefix}_catalog'}:
            shutil.copyfile(report, audit_dir / report.name)
    return describe_dataset(package, facts, dictionary, table, [source_dir / name for name in sources],
                            source_dir, counts, audit_dir)


def build(source_dir, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.build-history-', dir=destination.parent) as directory:
        scratch = Path(directory)
        package = scratch / 'package'
        package.mkdir()
        datasets = [
            build_market(source_dir, package, scratch),
            build_workbook(source_dir, package, scratch, dataset='dwd_indicator_value', table='dim_indicator',
                           prefix='indicator', sources=['商品期货日成交额.xlsx', '指标集1_数据.xlsx'],
                           types=INDICATOR_TYPES),
            build_workbook(source_dir, package, scratch, dataset='dwd_calendar_release',
                           table='dim_indicator_definition', prefix='calendar', sources=['日历数据.xlsx'],
                           types=CALENDAR_TYPES),
        ]
        metadata = {'schema_version': FORMAT_VERSION, 'datasets': datasets}
        package_id = identifier(metadata)
        manifest = json_bytes({**metadata, 'package_id': package_id}) + b'\n'
        (package / 'manifest.json').write_bytes(manifest)
        if destination.exists():
            if (destination / 'manifest.json').read_bytes() != manifest:
                raise ValueError(f'{destination} contains a different package. Specify another --output-dir.')
        else:
            package.rename(destination)
    for dataset in datasets:
        print(dataset['dataset'], dataset['facts']['rows'], dataset['dictionary']['rows'])
    print(package_id, destination)


def main():
    parser = argparse.ArgumentParser(description='清洗结构化历史数据并构建可导入交付包')
    parser.add_argument('--source-dir', type=Path, default=ROOT / 'data')
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'cleaned-data' / 'warehouse')
    args = parser.parse_args()
    build(args.source_dir.resolve(), args.output_dir.resolve())


if __name__ == '__main__':
    main()
