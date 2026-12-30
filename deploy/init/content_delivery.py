"""Package or restore one consistent release of the content warehouse."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import gzip
import io
from itertools import islice
import json
import os
from pathlib import Path
import re
import tarfile
from time import monotonic
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import boto3
from boto3.s3.transfer import TransferConfig
from botocore.config import Config
import pymysql
from pymysql.cursors import SSCursor

from history_manifest import digest, identifier, json_bytes

BUCKET = 'guoyuan-ods'
INDEX = 'guoyuan-content-v1'
ALIAS = 'guoyuan-content'
SNAPSHOT = 'content'
ROOT = Path('/snapshots')
TABLES = ('source_file', 'dim_publisher', 'dwd_content_item', 'content_source_excerpt',
          'dwd_content_asset_impact', 'content_extraction_run')
SOURCE_FILTER = " WHERE source_file_id IN (SELECT source_file_id FROM dwd_content_item)"
MEDIA_PREFIX = 'raw/content-media/'
MAX_IN_MEMORY = 8 * 1024 * 1024
TRANSFER = TransferConfig(multipart_threshold=64 * 1024 * 1024, multipart_chunksize=64 * 1024 * 1024,
                          max_concurrency=3)


def emit(stage, started, **values):
    print(json.dumps({'stage': stage, 'seconds': round(monotonic() - started, 2), **values}), flush=True)


def es(method, route, data=None, allow_missing=False):
    request = Request(os.environ.get('CONTENT_ES_URL', 'http://openmetadata-search:9200') + route,
                      data=json_bytes(data) if data is not None else None, method=method,
                      headers={'Content-Type': 'application/json'})
    try:
        with urlopen(request, timeout=1800) as response:
            return json.load(response)
    except HTTPError as error:
        if allow_missing and error.code == 404:
            return None
        detail = json.load(error)['error']
        raise RuntimeError(f'Elasticsearch {method} {route}: {detail}') from error


@contextmanager
def database():
    db = pymysql.connect(host=os.environ.get('CONTENT_MYSQL_HOST', 'mysql'),
                         port=int(os.environ.get('CONTENT_MYSQL_PORT', '3306')),
                         user='guoyuan', database='guoyuan_data', charset='utf8mb4',
                         password=os.environ['MYSQL_PASSWORD'])
    with db, db.cursor() as cursor:
        cursor.execute("SELECT GET_LOCK('guoyuan-content-import', 0)")
        if cursor.fetchone()[0] != 1:
            raise RuntimeError('Another content import or delivery task is running')
        yield db, cursor


def object_store(workers):
    return boto3.client('s3', endpoint_url=os.environ.get('CONTENT_S3_URL', 'http://seaweedfs:8333'),
                        region_name='us-east-1', config=Config(max_pool_connections=workers + 4,
                        s3={'addressing_style': 'path'}, request_checksum_calculation='when_required',
                        response_checksum_validation='when_required'))


def sql_counts(cursor):
    cursor.execute('SELECT source_type, COUNT(*) FROM dwd_content_item GROUP BY source_type')
    return dict(cursor.fetchall())


def verify_search(expected, samples):
    response = es('POST', f'/{ALIAS}/_search?allow_partial_search_results=false', {
        'size': 0, 'track_total_hits': True, 'aggs': {'sources': {'terms': {'field': 'source_type', 'size': 20}}},
    })
    buckets = response['aggregations']['sources']['buckets']
    if response['hits']['total']['value'] != sum(expected.values()) or {b['key']: b['doc_count'] for b in buckets} != expected:
        raise RuntimeError('Elasticsearch source counts do not match MySQL')
    documents = es('POST', f'/{ALIAS}/_mget?_source=detail_revision', {'ids': list(samples)})['docs']
    if {row['_id']: row.get('_source', {}).get('detail_revision') for row in documents} != samples:
        raise RuntimeError('Elasticsearch sample revisions do not match MySQL')


def verify_details(cursor, s3, samples):
    for content_id, revision in samples.items():
        cursor.execute('''SELECT i.detail_object_key, s.object_key, s.size_bytes
            FROM dwd_content_item i JOIN source_file s USING (source_file_id) WHERE content_id=%s''', (content_id,))
        key, source_key, source_size = cursor.fetchone()
        result = s3.get_object(Bucket=BUCKET, Key=key)
        with closing(result['Body']) as body:
            detail = json.loads(gzip.decompress(body.read()))
        if identifier(detail) != revision:
            raise RuntimeError(f'Archived detail revision differs: {content_id}')
        if s3.head_object(Bucket=BUCKET, Key=source_key)['ContentLength'] != source_size:
            raise RuntimeError(f'Archived source size differs: {source_key}')
        for image in detail['images']:
            if image.get('object_key'):
                s3.head_object(Bucket=BUCKET, Key=image['object_key'])


def dump_tables(db, package):
    manifest = {}
    for table in TABLES:
        started = monotonic()
        path = package / f'{table}.jsonl.gz'
        condition = SOURCE_FILTER if table == 'source_file' else ''
        with db.cursor(SSCursor) as cursor, gzip.open(path, 'wb', compresslevel=3) as output:
            cursor.execute(f'SELECT * FROM {table}{condition}')
            columns = [column[0] for column in cursor.description]
            count = 0
            for row in cursor:
                output.write(json.dumps(row, ensure_ascii=False, default=str, separators=(',', ':')).encode() + b'\n')
                count += 1
        manifest[table] = {'columns': columns, 'rows': count, 'sha256': digest(path)}
        emit('package_mysql_table', started, table=table, rows=count, bytes=path.stat().st_size)
    return manifest


def object_keys(db, s3):
    with db.cursor(SSCursor) as cursor:
        cursor.execute('''SELECT object_key FROM source_file WHERE source_file_id IN (SELECT source_file_id FROM dwd_content_item)
            UNION SELECT detail_object_key FROM dwd_content_item
            UNION SELECT result_object_key FROM content_extraction_run
            UNION SELECT cover_object_key FROM dwd_content_item
                  WHERE cover_object_key IS NOT NULL AND cover_object_key NOT LIKE %s''', (MEDIA_PREFIX + '%',))
        for key, in cursor:
            yield key
    for page in s3.get_paginator('list_objects_v2').paginate(Bucket=BUCKET, Prefix=MEDIA_PREFIX):
        for entry in page.get('Contents', []):
            yield entry['Key']


def get_object(s3, key):
    item = s3.get_object(Bucket=BUCKET, Key=key)
    with closing(item.pop('Body')) as body:
        payload = body.read() if item['ContentLength'] <= MAX_IN_MEMORY else None
    info = tarfile.TarInfo('object')
    info.size = item['ContentLength']
    header = {name: item[name] for name in ('ContentType', 'ContentEncoding', 'Metadata') if name in item}
    info.pax_headers = {'guoyuan.key': key, 'guoyuan.headers': json.dumps(header, ensure_ascii=False)}
    return info, payload


def dump_objects(db, s3, package, workers):
    files = []
    with ThreadPoolExecutor(workers) as pool:
        keys = object_keys(db, s3)
        while batch := list(islice(keys, 10_000)):
            started = monotonic()
            path = package / f'objects-{len(files):05d}.tar'
            with tarfile.open(path, 'w', format=tarfile.PAX_FORMAT) as archive:
                remaining = iter(batch)
                while window := list(islice(remaining, workers * 2)):
                    for key, (info, payload) in zip(window, pool.map(lambda key: get_object(s3, key), window), strict=True):
                        if payload is None:
                            with closing(s3.get_object(Bucket=BUCKET, Key=key)['Body']) as body:
                                archive.addfile(info, body)
                        else:
                            archive.addfile(info, io.BytesIO(payload))
            files.append({'name': path.name, 'rows': len(batch), 'sha256': digest(path)})
            emit('package_objects', started, file=path.name, objects=len(batch), bytes=path.stat().st_size)
    return files


def repository(name, readonly):
    repo = f'guoyuan-delivery-{name}'
    es('PUT', '/_snapshot/' + repo, {'type': 'fs', 'settings': {
        'location': f'{name}/elasticsearch', 'readonly': readonly, 'compress': True,
    }})
    return '/_snapshot/' + repo + '/' + SNAPSHOT


def create(db, cursor, s3, package, workers, expected):
    counts = sql_counts(cursor)
    if not counts or (expected is not None and sum(counts.values()) != expected):
        raise RuntimeError(f'Unexpected MySQL source counts: {counts}')
    cursor.execute('SELECT COUNT(*) FROM content_index_pending')
    if cursor.fetchone()[0]:
        raise RuntimeError('Content indexing is still pending')
    cursor.execute('''SELECT CAST(content_id AS CHAR), detail_revision FROM dwd_content_item
        WHERE summary IS NOT NULL ORDER BY content_id LIMIT 12''')
    samples = dict(cursor.fetchall())
    cursor.execute('SELECT CAST(content_id AS CHAR), detail_revision FROM dwd_content_item ORDER BY content_id DESC LIMIT 12')
    samples.update(cursor.fetchall())
    cursor.execute('''SELECT DISTINCT a.asset_id, a.wind_code FROM dim_asset a
        JOIN dwd_content_asset_impact x ON x.asset_id=a.asset_id ORDER BY a.asset_id''')
    assets = [list(row) for row in cursor.fetchall()]
    verify_search(counts, samples)
    verify_details(cursor, s3, samples)
    package.mkdir()
    # Elasticsearch runs as 1000:0. Only its new snapshot directory needs group write.
    snapshot_dir = package / 'elasticsearch'
    snapshot_dir.mkdir()
    snapshot_dir.chmod(0o770)
    path = repository(package.name, readonly=False)
    manifests = dump_tables(db, package)
    objects = dump_objects(db, s3, package, workers)
    started = monotonic()
    result = es('PUT', path + '?wait_for_completion=true', {'indices': INDEX, 'include_global_state': False})
    if result['snapshot']['state'] != 'SUCCESS' or result['snapshot']['indices'] != [INDEX]:
        raise RuntimeError('Content snapshot did not succeed')
    emit('package_snapshot', started, index=INDEX)
    manifest = {'schema_version': 1, 'source_counts': counts, 'samples': samples, 'asset_bindings': assets,
                'tables': manifests, 'objects': objects, 'snapshot_uuid': result['snapshot']['uuid']}
    (package / 'manifest.json').write_bytes(json_bytes({**manifest, 'package_id': identifier(manifest)}) + b'\n')


def check_file(path, checksum):
    if digest(path) != checksum:
        raise RuntimeError(f'Package checksum mismatch: {path.name}')


def load_tables(cursor, package, tables):
    for table in TABLES:
        started = monotonic()
        spec = tables[table]
        cursor.execute(f'SELECT * FROM {table} LIMIT 0')
        columns = [column[0] for column in cursor.description]
        if columns != spec['columns']:
            raise RuntimeError(f'Table columns do not match package: {table}')
        path = package / f'{table}.jsonl.gz'
        check_file(path, spec['sha256'])
        names = ', '.join(f'`{column}`' for column in columns)
        placeholders = ', '.join(['%s'] * len(columns))
        sql = f'INSERT INTO {table} ({names}) VALUES ({placeholders})'
        if table == 'source_file':
            sql += ' ON DUPLICATE KEY UPDATE source_file_id=source_file.source_file_id'
        count = 0
        with gzip.open(path, 'rb') as stream:
            while batch := list(islice(stream, 1000)):
                rows = [json.loads(line) for line in batch]
                cursor.executemany(sql, rows)
                if table == 'source_file':
                    placeholders = ', '.join(['%s'] * len(rows))
                    cursor.execute(f'SELECT * FROM source_file WHERE source_file_id IN ({placeholders})',
                                   tuple(row[0] for row in rows))
                    if sorted(map(tuple, rows)) != sorted(cursor.fetchall()):
                        raise RuntimeError('Existing source_file rows do not match the package')
                count += len(rows)
        if count != spec['rows']:
            raise RuntimeError(f'Package row count does not match: {table}')
        emit('restore_mysql_table', started, table=table, rows=count)


def put_object(s3, key, headers, payload):
    s3.put_object(Bucket=BUCKET, Key=key, Body=payload, **headers)


def restore_objects(db, cursor, s3, package, objects, workers):
    with ThreadPoolExecutor(workers) as pool:
        for spec in objects:
            cursor.execute('SELECT sha256 FROM content_delivery_objects WHERE file_name=%s', (spec['name'],))
            previous = cursor.fetchone()
            if previous:
                if previous[0] != spec['sha256']:
                    raise RuntimeError(f"Restored archive checksum differs: {spec['name']}")
                continue
            started = monotonic()
            path = package / spec['name']
            check_file(path, spec['sha256'])
            count = 0
            with tarfile.open(path, 'r:') as archive:
                members = iter(archive)
                while window := list(islice(members, workers * 2)):
                    operations = []
                    for member in window:
                        if not member.isfile():
                            raise RuntimeError(f'Unexpected archive member: {member.name}')
                        key = member.pax_headers['guoyuan.key']
                        headers = json.loads(member.pax_headers['guoyuan.headers'])
                        with archive.extractfile(member) as source:
                            if member.size <= MAX_IN_MEMORY:
                                operations.append(pool.submit(put_object, s3, key, headers, source.read()))
                            else:
                                s3.upload_fileobj(source, BUCKET, key, ExtraArgs=headers, Config=TRANSFER)
                        count += 1
                    for operation in operations:
                        operation.result()
            if count != spec['rows']:
                raise RuntimeError(f'Package object count does not match: {path.name}')
            cursor.execute('INSERT INTO content_delivery_objects VALUES (%s, %s)', (path.name, spec['sha256']))
            db.commit()
            emit('restore_objects', started, file=path.name, objects=count, bytes=path.stat().st_size)


def restore(db, cursor, s3, package, workers):
    manifest = json.loads((package / 'manifest.json').read_bytes())
    package_id = manifest.pop('package_id')
    if manifest['schema_version'] != 1 or identifier(manifest) != package_id:
        raise RuntimeError('Content package manifest is invalid')
    for asset_id, wind_code in manifest['asset_bindings']:
        cursor.execute('SELECT wind_code FROM dim_asset WHERE asset_id=%s', (asset_id,))
        if cursor.fetchone() != (wind_code,):
            raise RuntimeError(f'History package asset binding differs: {asset_id}, {wind_code}')
    cursor.execute('''CREATE TABLE IF NOT EXISTS content_delivery_state (
        slot TINYINT PRIMARY KEY, package_id CHAR(64) NOT NULL, status VARCHAR(16) NOT NULL)''')
    cursor.execute('''CREATE TABLE IF NOT EXISTS content_delivery_objects (
        file_name VARCHAR(64) PRIMARY KEY, sha256 CHAR(64) NOT NULL)''')
    cursor.execute('SELECT package_id, status FROM content_delivery_state WHERE slot=1')
    previous = cursor.fetchone()
    counts = sql_counts(cursor)
    if (previous and previous[0] != package_id) or (counts and not previous):
        raise RuntimeError('Restore requires an empty content database or a retry of the same package')
    if previous and previous[1] == 'ready':
        if counts != manifest['source_counts']:
            raise RuntimeError('Restored MySQL source counts changed')
        verify_search(counts, manifest['samples'])
        verify_details(cursor, s3, manifest['samples'])
        return
    if not previous:
        if es('GET', '/' + INDEX, allow_missing=True) is not None:
            raise RuntimeError('Restore requires an empty content index')
        cursor.execute("INSERT INTO content_delivery_state VALUES (1, %s, 'restoring')", (package_id,))
        db.commit()
    started = monotonic()
    path = repository(package.name, readonly=True)
    snapshot, = es('GET', path)['snapshots']
    if snapshot['uuid'] != manifest['snapshot_uuid'] or snapshot['state'] != 'SUCCESS':
        raise RuntimeError('Elasticsearch snapshot does not match the manifest')
    if es('GET', '/' + INDEX, allow_missing=True) is None:
        result = es('POST', path + '/_restore?wait_for_completion=true', {
            'indices': INDEX, 'include_global_state': False, 'include_aliases': True,
        })
        if result['snapshot']['shards']['failed']:
            raise RuntimeError('Elasticsearch snapshot restore failed')
    verify_search(manifest['source_counts'], manifest['samples'])
    emit('restore_snapshot', started, index=INDEX)
    restore_objects(db, cursor, s3, package, manifest['objects'], workers)
    load_tables(cursor, package, manifest['tables'])
    if sql_counts(cursor) != manifest['source_counts']:
        raise RuntimeError('Restored MySQL source counts do not match the manifest')
    verify_details(cursor, s3, manifest['samples'])
    cursor.execute("UPDATE content_delivery_state SET status='ready' WHERE slot=1")
    db.commit()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('create', 'restore'))
    parser.add_argument('name', nargs='?', default=os.environ.get('CONTENT_PACKAGE_NAME', 'release'))
    parser.add_argument('--workers', type=int, default=16)
    parser.add_argument('--expected-records', type=int)
    args = parser.parse_args()
    if not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', args.name) or not 1 <= args.workers <= 32:
        parser.error('Use a lowercase package name and 1–32 workers')
    started = monotonic()
    package = ROOT / args.name
    s3 = object_store(args.workers)
    with database() as (db, cursor):
        for file in ('002_content.sql', '003_content_preview.sql'):
            for statement in (Path(__file__).parent / 'mysql' / file).read_text().split(';'):
                if statement.strip():
                    cursor.execute(statement)
        if args.command == 'create':
            create(db, cursor, s3, package, args.workers, args.expected_records)
        else:
            restore(db, cursor, s3, package, args.workers)
        emit(args.command + '_complete', started, source_counts=sql_counts(cursor), package=args.name)


if __name__ == '__main__':
    main()
