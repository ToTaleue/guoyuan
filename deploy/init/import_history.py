import argparse
import csv
from hashlib import sha256
import io
import json
import os
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as parquet
import pymysql

from history_manifest import DIMENSIONS, csv_rows, digest, json_bytes, read_manifest

PACKAGE = Path('/package')
DATABASE = 'guoyuan_data'
BUCKET = 'guoyuan-ods'
BUSINESS_KEYS = {
    'dwd_asset_daily': 'asset_id, trade_date, measure',
    'dwd_indicator_value': 'indicator_id, observation_date',
    'dwd_calendar_release': 'release_id',
}
CALENDAR = 'dwd_calendar_release'
CALENDAR_VALUES = ('former', 'forecast', 'actual')


def clickhouse_request(query, data=None, *, gzip=False):
    params = urlencode({'database': DATABASE, 'query': query, 'wait_end_of_query': 1,
                        'input_format_null_as_default': 0})
    request = Request(f'http://clickhouse:8123/?{params}', method='POST', data=data or b'', headers={
        'X-ClickHouse-User': 'guoyuan', 'X-ClickHouse-Key': os.environ['CLICKHOUSE_PASSWORD'],
    })
    if gzip:
        request.add_header('Content-Encoding', 'gzip')
    try:
        return urlopen(request, timeout=180)
    except HTTPError as error:
        raise RuntimeError(f"ClickHouse request failed with HTTP {error.code}") from None


def clickhouse(query, data=None):
    with clickhouse_request(query, data) as response:
        return response.read().decode().strip()


def apply_ddl(directory, execute):
    for file in sorted(Path(directory).glob('*.sql')):
        for statement in file.read_text().split(';'):
            if statement.strip():
                execute(statement)


def ensure_bucket(s3):
    try:
        s3.head_bucket(Bucket=BUCKET)
    except ClientError as error:
        if error.response['ResponseMetadata']['HTTPStatusCode'] != 404:
            raise
        s3.create_bucket(Bucket=BUCKET)


def archive_object(s3, key, payload, checksum, size):
    try:
        current = s3.head_object(Bucket=BUCKET, Key=key)
    except ClientError as error:
        if error.response['ResponseMetadata']['HTTPStatusCode'] != 404:
            raise
    else:
        if current['ContentLength'] == size and current['Metadata'].get('sha256') == checksum:
            return
        raise ValueError(f'Archived object differs from manifest: {key}')
    s3.put_object(Bucket=BUCKET, Key=key, Body=payload, ContentLength=size, Metadata={'sha256': checksum})
    result = s3.head_object(Bucket=BUCKET, Key=key)
    if result['ContentLength'] != size or result['Metadata'].get('sha256') != checksum:
        raise ValueError(f'Could not verify archived object: {key}')


def product_key(dataset, artifact):
    return f"batches/{dataset['batch_id']}/products/{Path(artifact['path']).name}"


def archive_dataset(s3, dataset):
    prefix = f"batches/{dataset['batch_id']}"
    for source in dataset['sources']:
        with (PACKAGE / source['path']).open('rb') as stream:
            archive_object(s3, source['object_key'], stream, source['sha256'], source['bytes'])
    for artifact in (dataset['facts'], dataset['dictionary']):
        with (PACKAGE / artifact['path']).open('rb') as stream:
            archive_object(s3, product_key(dataset, artifact), stream, artifact['sha256'], artifact['bytes'])
    for artifact in dataset['audit']:
        path = PACKAGE / artifact['path']
        with path.open('rb') as stream:
            archive_object(s3, f'{prefix}/audit/{path.name}', stream, artifact['sha256'], artifact['bytes'])
    key = f'{prefix}/manifest.json'
    payload = json_bytes(dataset) + b'\n'
    archive_object(s3, key, payload, sha256(payload).hexdigest(), len(payload))
    return key


def dictionary_ids(cursor, dataset):
    table, code, id_column, fields = DIMENSIONS[dataset['dataset']]
    definitions = list(csv_rows(PACKAGE / dataset['dictionary']['path']))
    business_codes = {row[code] for row in definitions}
    if '' in business_codes or len(business_codes) != len(definitions):
        raise ValueError(f'Empty or duplicate business key in {table}')
    columns = ', '.join((code, *fields))
    placeholders = ', '.join(['%s'] * (len(fields) + 1))
    updates = ', '.join(f'{field} = incoming.{field}' for field in fields)
    cursor.executemany(
        f'INSERT INTO {table} ({columns}) VALUES ({placeholders}) AS incoming ON DUPLICATE KEY UPDATE {updates}',
        [(row[code], *(row[field] or None for field in fields)) for row in definitions],
    )
    cursor.execute(f'SELECT {code}, {id_column} FROM {table}')
    return {key: value for key, value in cursor if key in business_codes}


def load_table(dataset, lookup):
    target = dataset['dataset']
    batch_id = dataset['batch_id']
    _, code, id_column, _ = DIMENSIONS[target]
    rows = parquet.read_table(PACKAGE / dataset['facts']['path'])
    ids = {key: lookup[key] for key in rows[code].unique().to_pylist() if key}
    foreign_keys = pa.array([ids.get(key) for key in rows[code].to_pylist()], type=pa.uint64())
    rows = rows.drop([code]).append_column(id_column, foreign_keys)
    rows = rows.append_column('batch_id', pa.repeat(batch_id, len(rows)))

    if target == 'dwd_calendar_release':
        rows = rows.append_column('fallback_name', pc.if_else(pc.is_null(foreign_keys), rows['raw_name'], None))
        rows = rows.set_column(rows.schema.get_field_index('release_stage'), 'release_stage',
                               pc.if_else(pc.equal(rows['release_stage'], ''), None, rows['release_stage']))
        omitted = ['raw_name', 'source_file_id', 'source_sheet', 'source_row'] + [f'{part}_raw' for part in CALENDAR_VALUES]
        rows = rows.drop(omitted)
        detail_names = {f'{part}_detail' for part in CALENDAR_VALUES}
        column_types = {
            'series_id': 'Nullable(UInt64)', 'region_code': 'UInt32', 'release_clock': 'UInt32',
            'release_date': 'Date32', 'observation_start': 'Nullable(Date32)', 'observation_end': 'Nullable(Date32)',
            'release_stage': 'Nullable(String)', 'fallback_name': 'Nullable(String)',
            'available_at': "Nullable(DateTime64(6, 'UTC'))",
            **{f'{part}_value': 'Nullable(Decimal(38, 20))' for part in CALENDAR_VALUES},
        }
        fields = ', '.join(f'{name} {column_types.get(name, "String")}' for name in rows.column_names)
        input_structure = fields.replace("'", "\\'")
        select = ', '.join(calendar_detail(name) if name in detail_names else name for name in rows.column_names)
        query = f"INSERT INTO {target} ({', '.join(rows.column_names)}) SELECT {select} FROM input('{input_structure}') FORMAT Parquet"
    else:
        if foreign_keys.null_count:
            raise ValueError(f'Missing dictionary keys for {target}')
        query = f"INSERT INTO {target} ({', '.join(rows.column_names)}) FORMAT Parquet"
    with io.BytesIO() as buffer:
        parquet.write_table(rows, buffer, compression='zstd')
        clickhouse(query, buffer.getvalue())


def calendar_detail(column):
    decimals = {name: f"toDecimal128OrNull(JSONExtractString({column}, '{name}'), 20)"
                for name in ('lower', 'upper', 'reference_value')}
    return (f"tuple({decimals['lower']}, {decimals['upper']}, JSONExtract({column}, 'votes', 'Map(String, UInt16)'), "
            f"{decimals['reference_value']}, nullIf(JSONExtractString({column}, 'reference_kind'), ''))")


def check_facts(dataset):
    target, batch = dataset['dataset'], dataset['batch_id']
    actual, unique = map(int, clickhouse(f"SELECT count(), uniqExact(tuple({BUSINESS_KEYS[target]})) "
                                        f"FROM {target} WHERE batch_id = '{batch}'").split())
    if actual != dataset['facts']['rows'] or actual != unique:
        raise ValueError(f"{target}: expected {dataset['facts']['rows']} rows, got {actual} rows and {unique} unique keys")
    return actual


def import_calendar_sources(dataset):
    batch = dataset['batch_id']
    expected = dataset['facts']['rows']
    query = ("SELECT count(), uniqExact(release_id) FROM dwd_calendar_source "
             f"WHERE batch_id = '{batch}'")
    count, unique = map(int, clickhouse(query).split())
    if count == unique == expected:
        return
    if count:
        clickhouse(f"ALTER TABLE dwd_calendar_source DELETE WHERE batch_id = '{batch}' SETTINGS mutations_sync = 2")
    columns = ['release_id', 'source_file_id', 'source_sheet', 'source_row']
    rows = parquet.read_table(PACKAGE / dataset['facts']['path'], columns=columns)
    rows = rows.append_column('batch_id', pa.repeat(batch, len(rows)))
    with io.BytesIO() as buffer:
        parquet.write_table(rows, buffer, compression='zstd')
        clickhouse(f"INSERT INTO dwd_calendar_source ({', '.join(rows.column_names)}) FORMAT Parquet", buffer.getvalue())
    if tuple(map(int, clickhouse(query).split())) != (expected, expected):
        raise ValueError(f'Calendar source mapping does not match batch {batch}')
    print(f'dwd_calendar_source: {expected} record locations verified')


def import_dataset(cursor, s3, package_id, dataset):
    table, batch_id = dataset['dataset'], dataset['batch_id']
    manifest_key = archive_dataset(s3, dataset)
    cursor.execute('SELECT status FROM ingest_batch WHERE batch_id = %s', (batch_id,))
    previous = cursor.fetchone()
    if previous and previous[0] == 'ready':
        if table == 'dwd_calendar_release':
            import_calendar_sources(dataset)
        print(f'{table}: already ready, {check_facts(dataset)} rows')
        return
    cursor.execute('INSERT INTO ingest_batch (batch_id, package_id, dataset, manifest_key, status) '
                   "VALUES (%s, %s, %s, %s, 'running') AS incoming ON DUPLICATE KEY UPDATE status = incoming.status",
                   (batch_id, package_id, table, manifest_key))
    try:
        cursor.executemany('INSERT INTO source_file (source_file_id, source_name, object_key, size_bytes) '
                           'VALUES (%s, %s, %s, %s) ON DUPLICATE KEY UPDATE source_file_id = source_file.source_file_id',
                           [(item['sha256'], item['source_name'], item['object_key'], item['bytes']) for item in dataset['sources']])
        lookup = dictionary_ids(cursor, dataset)
        if len(lookup) != dataset['dictionary']['rows']:
            raise ValueError(f'Could not match all dictionary entries for {table}')
        if previous:
            clickhouse(f"ALTER TABLE {table} DELETE WHERE batch_id = '{batch_id}' SETTINGS mutations_sync = 2")
        load_table(dataset, lookup)
        total = check_facts(dataset)
        if table == 'dwd_calendar_release':
            import_calendar_sources(dataset)
        cursor.executemany('INSERT INTO ingest_result (batch_id, target_table, status, row_count) '
                           "VALUES (%s, %s, 'ready', %s) AS incoming "
                           'ON DUPLICATE KEY UPDATE status = incoming.status, row_count = incoming.row_count, error = NULL',
                           [(batch_id, dataset['dictionary']['table'], len(lookup)), (batch_id, table, total),
                            (batch_id, 'source_file', len(dataset['sources']))])
        cursor.execute("UPDATE ingest_batch SET status = 'ready', ready_at = UTC_TIMESTAMP(6) WHERE batch_id = %s",
                       (batch_id,))
        print(f'{table}: ready, {total} rows, {len(lookup)} dictionary entries, {len(dataset["sources"])} ODS files')
    except Exception as error:
        cursor.execute("UPDATE ingest_batch SET status = 'failed' WHERE batch_id = %s", (batch_id,))
        cursor.execute('INSERT INTO ingest_result (batch_id, target_table, status, row_count, error) '
                       "VALUES (%s, %s, 'failed', 0, %s) AS incoming "
                       'ON DUPLICATE KEY UPDATE status = incoming.status, row_count = 0, error = incoming.error',
                       (batch_id, table, str(error)[:2048]))
        raise


def calendar_revision(cursor, s3, manifest):
    cursor.execute("SELECT package_id FROM ingest_package WHERE status = 'ready' "
                   'ORDER BY ready_at DESC, package_id DESC LIMIT 1')
    current = cursor.fetchone()
    if current is None:
        raise ValueError('Import the initial history package before a calendar update')
    key = f'packages/{current[0]}/manifest.json'
    with s3.get_object(Bucket=BUCKET, Key=key)['Body'] as body:
        previous = json.load(body)
    previous_datasets = {item['dataset']: item for item in previous['datasets']}
    datasets = {item['dataset']: item for item in manifest['datasets']}
    calendar = datasets[CALENDAR]
    previous_calendar = previous_datasets[CALENDAR]
    if (manifest['schema_version'] != previous['schema_version']
            or any(dataset != previous_datasets[name] for name, dataset in datasets.items() if name != CALENDAR)
            or calendar['sources'] != previous_calendar['sources']
            or calendar['facts']['rows'] != previous_calendar['facts']['rows']):
        raise ValueError('Calendar update requires the same price and indicator batches, calendar sources and row count')
    key = product_key(previous_calendar, previous_calendar['dictionary'])
    with s3.get_object(Bucket=BUCKET, Key=key)['Body'] as body:
        archived = io.StringIO(body.read().decode('utf-8'))
    definitions = {row['series_code']: row for row in csv_rows(PACKAGE / calendar['dictionary']['path'])}
    if any(definitions.get(row['series_code']) != row for row in csv.DictReader(archived, strict=True)):
        raise ValueError('Calendar update must preserve published series definitions')
    return calendar


def import_package(cursor, manifest, *, calendar_update=False):
    package_id = manifest['package_id']
    cursor.execute("SELECT GET_LOCK('guoyuan_history_import', 30)")
    if cursor.fetchone()[0] != 1:
        raise RuntimeError('Could not acquire history import lock')
    apply_ddl('mysql', cursor.execute)
    # The table definition only adds this index on fresh databases.
    cursor.execute("""
        SELECT 1 FROM information_schema.statistics
        WHERE table_schema = DATABASE() AND table_name = 'dwd_content_item'
          AND index_name = 'content_date_id'
        LIMIT 1
        """)
    if cursor.fetchone() is None:
        cursor.execute("""
            ALTER TABLE dwd_content_item ADD INDEX content_date_id (content_date, content_id),
            ALGORITHM=INPLACE, LOCK=NONE
            """)
        print('dwd_content_item: added content_date_id index')
    apply_ddl('clickhouse', clickhouse)
    datasets = manifest['datasets']
    s3 = boto3.client('s3', endpoint_url='http://seaweedfs:8333', config=Config(s3={'addressing_style': 'path'}))
    if calendar_update:
        datasets = [calendar_revision(cursor, s3, manifest)]
    else:
        cursor.execute('SELECT package_id FROM ingest_package WHERE package_id = %s LIMIT 1', (package_id,))
        if cursor.fetchone() is None:
            cursor.execute('SELECT package_id FROM ingest_package LIMIT 1')
            if cursor.fetchone():
                raise ValueError('This deployment already has a different package. Use --calendar-update for a calendar revision or a separate Compose project for a new initial snapshot.')
    cursor.execute('INSERT INTO ingest_package (package_id, schema_version, status) '
                   "VALUES (%s, %s, 'running') AS incoming ON DUPLICATE KEY UPDATE package_id = incoming.package_id",
                   (package_id, manifest['schema_version']))
    try:
        ensure_bucket(s3)
        path = PACKAGE / 'manifest.json'
        with path.open('rb') as stream:
            archive_object(s3, f'packages/{package_id}/manifest.json', stream, digest(path), path.stat().st_size)
        for dataset in datasets:
            import_dataset(cursor, s3, package_id, dataset)
        cursor.execute("UPDATE ingest_package SET status = 'ready', error = NULL, "
                       'ready_at = COALESCE(ready_at, UTC_TIMESTAMP(6)) WHERE package_id = %s', (package_id,))
        print(f'Package {package_id} ready')
    except Exception as error:
        cursor.execute("UPDATE ingest_package SET status = 'failed', error = %s WHERE package_id = %s",
                       (str(error)[:2048], package_id))
        raise


def main():
    parser = argparse.ArgumentParser(description='Import a structured history package')
    parser.add_argument('--calendar-update', action='store_true', help='Apply a calendar revision to an existing warehouse')
    args = parser.parse_args()
    manifest = read_manifest(PACKAGE)
    with pymysql.connect(host='mysql', user='guoyuan', password=os.environ['MYSQL_PASSWORD'],
                         database=DATABASE, charset='utf8mb4', autocommit=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SET time_zone = '+00:00'")
            import_package(cursor, manifest, calendar_update=args.calendar_update)


if __name__ == '__main__':
    main()
