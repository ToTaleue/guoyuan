import hashlib
import json
import os
import time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import boto3
import pymysql
from botocore.config import Config
from botocore.exceptions import ClientError, ConnectionClosedError, EndpointConnectionError

BATCH_DIR = Path('/input/batch')
SOURCE_DIR = Path('/input/source')
SCHEMA_DIR = Path(__file__).parent
CATALOG = '代码对照.csv'
PARQUET = 'market_daily.parquet'
REJECTS = 'rejects.jsonl'
SOURCE_FIELDS = ('asset_id', 'name', 'display_name', 'calendar', 'measure', 'source_file_id')
COUNT_FIELDS = ('input_rows', 'accepted_rows', 'duplicate_rows', 'rejected_rows')


def sha256(content):
    return hashlib.sha256(content).hexdigest()


def checked_file(directory, name, digest):
    if not name or Path(name).name != name or name in {'.', '..'}:
        raise ValueError(f'Expected a filename, got {name!r}')
    content = (directory / name).read_bytes()
    if sha256(content) != digest:
        raise ValueError(f'Checksum mismatch for {name}')
    return content


def read_batch():
    raw_manifest = (BATCH_DIR / 'manifest.json').read_bytes()
    manifest = json.loads(raw_manifest)
    if manifest['dataset'] != 'market_daily' or manifest['schema_version'] != 1:
        raise ValueError('Expected a market_daily batch with schema version 1')
    sources = manifest['sources']
    asset_ids = {source['asset_id'] for source in sources}
    if not sources or len(sources) != len(asset_ids):
        raise ValueError('Expected one source per asset')
    identity = {key: manifest[key] for key in ('dataset', 'schema_version', 'adapter_version', 'catalog_sha256')}
    identity['sources'] = [{key: source[key] for key in SOURCE_FIELDS} for source in sources]
    if sha256(json.dumps(identity, sort_keys=True).encode()) != manifest['batch_id']:
        raise ValueError('Batch ID does not match the source manifest')

    catalog_hash = manifest['catalog_sha256']
    originals = {catalog_hash: checked_file(SOURCE_DIR, CATALOG, catalog_hash)}
    for source in sources:
        input_rows, accepted, duplicates, rejected = (source[key] for key in COUNT_FIELDS)
        if min(input_rows, accepted, duplicates, rejected) < 0 or input_rows != accepted + duplicates + rejected:
            raise ValueError(f"Source counts do not reconcile for {source['name']}")
        digest = source['source_file_id']
        originals[digest] = checked_file(SOURCE_DIR, source['name'], digest)

    artifacts = {
        name: checked_file(BATCH_DIR, name, manifest['files'][name])
        for name in (PARQUET, REJECTS)
    }
    if len(artifacts[REJECTS].splitlines()) != sum(source['rejected_rows'] for source in sources):
        raise ValueError('Rejected row count does not match the manifest')
    return raw_manifest, manifest, originals, artifacts


def connect_bucket(bucket):
    s3 = boto3.client(
        's3', endpoint_url=os.environ['S3_ENDPOINT'],
        config=Config(s3={'addressing_style': 'path'}, connect_timeout=2, read_timeout=10,
                      retries={'total_max_attempts': 1}),
    )
    for attempt in range(30):
        try:
            s3.head_bucket(Bucket=bucket)
            return s3
        except ClientError as error:
            if error.response['ResponseMetadata']['HTTPStatusCode'] != 404:
                raise
            try:
                s3.create_bucket(Bucket=bucket)
            except s3.exceptions.BucketAlreadyOwnedByYou:
                pass
            return s3
        except (ConnectionClosedError, EndpointConnectionError):
            if attempt == 29:
                raise
            time.sleep(2)


def verify_object(s3, bucket, key, content):
    try:
        body = s3.get_object(Bucket=bucket, Key=key)['Body']
    except s3.exceptions.NoSuchKey:
        return False
    with body:
        if body.read() != content:
            raise ValueError(f'Archived bytes differ for {key}')
    return True


def archive_object(s3, bucket, key, content):
    if verify_object(s3, bucket, key, content):
        return
    s3.put_object(Bucket=bucket, Key=key, Body=content)
    if not verify_object(s3, bucket, key, content):
        raise ValueError(f'Archived object is missing after upload: {key}')


def clickhouse(query, data=None, **parameters):
    params = {'database': 'guoyuan', 'wait_end_of_query': 1, **parameters}
    if data is not None:
        params['query'] = query
    request = Request(
        f"{os.environ['CLICKHOUSE_URL']}/?{urlencode(params)}",
        data=query.encode() if data is None else data,
        headers={'X-ClickHouse-User': os.environ['CLICKHOUSE_USER'],
                 'X-ClickHouse-Key': os.environ['CLICKHOUSE_PASSWORD']},
    )
    with urlopen(request, timeout=60) as response:
        return response.read()


def load_market_rows(batch_id, sources, parquet):
    clickhouse((SCHEMA_DIR / 'clickhouse.sql').read_text())
    query = '''
        SELECT asset_id, source_file_id, measure, count() AS row_count
        FROM market_daily FINAL WHERE batch_id = {batch_id:String}
        GROUP BY asset_id, source_file_id, measure
        FORMAT JSONEachRow
    '''
    expected = {
        (source['asset_id'], source['source_file_id'], source['measure']): source['accepted_rows']
        for source in sources if source['accepted_rows']
    }
    actual = read_counts(query, batch_id)
    if any(count > expected.get(key, 0) for key, count in actual.items()):
        raise ValueError(f'Unexpected rows already stored for batch {batch_id}')
    if actual != expected:
        clickhouse('INSERT INTO market_daily FORMAT Parquet', parquet,
                   input_format_parquet_allow_missing_columns=0)
        if read_counts(query, batch_id) != expected:
            raise ValueError(f'ClickHouse counts do not reconcile for batch {batch_id}')
    return sum(expected.values())


def read_counts(query, batch_id):
    rows = clickhouse(query, param_batch_id=batch_id).splitlines()
    counts = {}
    for line in rows:
        row = json.loads(line)
        counts[row['asset_id'], row['source_file_id'], row['measure']] = int(row['row_count'])
    return counts


def reserve_batch(cursor, manifest, manifest_digest, manifest_key):
    batch_id = manifest['batch_id']
    # The MySQL session holds this lock until the import exits, including on failure.
    cursor.execute('SELECT GET_LOCK(%s, 30)', (batch_id,))
    if cursor.fetchone()[0] != 1:
        raise RuntimeError(f'Could not lock import for batch {batch_id}')
    cursor.execute('SELECT manifest_sha256 FROM ingest_batch WHERE batch_id = %s', (batch_id,))
    existing = cursor.fetchone()
    if existing is None:
        cursor.execute('''
            INSERT INTO ingest_batch (batch_id, schema_version, manifest_sha256, manifest_key, catalog_sha256)
            VALUES (%s, %s, %s, %s, %s)
        ''', (batch_id, manifest['schema_version'], manifest_digest, manifest_key, manifest['catalog_sha256']))
    elif existing[0] != manifest_digest:
        raise ValueError(f'Batch {batch_id} already has a different manifest')


def mark_ready(cursor, batch_id, sources, row_count):
    cursor.executemany('''
        INSERT INTO market_source (batch_id, asset_id, display_name, source_name, source_file_id,
                                   calendar, measure, input_rows, accepted_rows, duplicate_rows, rejected_rows)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE asset_id = market_source.asset_id
    ''', [(batch_id, source['asset_id'], source['display_name'], source['name'], source['source_file_id'],
           source['calendar'], source['measure'], *(source[key] for key in COUNT_FIELDS)) for source in sources])
    cursor.execute('''
        INSERT INTO ingest_result (batch_id, target_table, row_count)
        VALUES (%s, %s, %s), (%s, %s, %s)
        ON DUPLICATE KEY UPDATE row_count = ingest_result.row_count
    ''', (batch_id, 'market_source', len(sources), batch_id, 'market_daily', row_count))
    cursor.execute('UPDATE ingest_batch SET ready_at = UTC_TIMESTAMP(6) WHERE batch_id = %s AND ready_at IS NULL',
                   (batch_id,))


def main():
    raw_manifest, manifest, originals, artifacts = read_batch()
    batch_id = manifest['batch_id']
    prefix = f'dwd/market_daily/{batch_id}'
    manifest_key = f'{prefix}/manifest.json'
    bucket = os.environ['S3_BUCKET']
    with pymysql.connect(host='mysql', user=os.environ['MYSQL_USER'], password=os.environ['MYSQL_PASSWORD'],
                         database='guoyuan', charset='utf8mb4') as connection:
        with connection.cursor() as cursor:
            for statement in (SCHEMA_DIR / 'mysql.sql').read_text().split(';'):
                if statement.strip():
                    cursor.execute(statement)
            reserve_batch(cursor, manifest, sha256(raw_manifest), manifest_key)
            connection.commit()

            s3 = connect_bucket(bucket)
            for digest, content in originals.items():
                archive_object(s3, bucket, f'ods/sha256/{digest}', content)
            for name, content in artifacts.items():
                archive_object(s3, bucket, f'{prefix}/{name}', content)
            archive_object(s3, bucket, manifest_key, raw_manifest)

            row_count = load_market_rows(batch_id, manifest['sources'], artifacts[PARQUET])
            mark_ready(cursor, batch_id, manifest['sources'], row_count)
            connection.commit()
    print(f"Batch {batch_id} ready: {row_count} market_daily rows from {len(manifest['sources'])} assets")


if __name__ == '__main__':
    main()
