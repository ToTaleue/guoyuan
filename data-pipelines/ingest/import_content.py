"""Publish source content or validated extraction results and synchronize the search index."""
import argparse
import gzip
import json
import os
import sqlite3
import subprocess
import sys
from collections import Counter, defaultdict
from contextlib import closing, contextmanager, nullcontext
from hashlib import sha256
from pathlib import Path, PurePosixPath
from time import monotonic

import boto3
import pymysql
from boto3.s3.transfer import TransferConfig
from botocore.config import Config
from botocore.exceptions import ClientError
from history_manifest import digest, identifier, json_bytes, source_object_key

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'data-pipelines/cleaning/资讯数据'))
from extract_content import article_parts, article_payload, source_coverage
from plan_review import review_reasons

BUCKET = 'guoyuan-ods'
INDEX = 'guoyuan-content-v1'
ALIAS = 'guoyuan-content'
SOURCE_KEYS = ('source_type', 'source_record_key', 'source_file_id', 'source_locator')
IMPACT_FIELDS = ('asset_mention', 'asset_type', 'direction', 'statement_type', 'attribution',
                 'horizon_text', 'condition_text', 'evidence', 'evidence_source', 'evidence_image_key')
INDEX_MAPPING = {
    'mappings': {'dynamic': False, 'properties': {
        **{name: {'type': 'keyword'} for name in ('content_id', 'source_type', 'publisher_id', 'author_id',
                                                 'asset_ids', 'detail_revision', 'context_status')},
        **{name: {'type': 'text'} for name in ('title', 'summary', 'body', 'ocr_text', 'image_description')},
        'content_date': {'type': 'date'}, 'published_at': {'type': 'date'},
        'impacts': {'type': 'nested', 'properties': {
            **{name: {'type': 'keyword'} for name in ('asset_id', 'asset_type', 'direction', 'statement_type')},
            'asset_mention': {'type': 'text'},
        }},
    }},
    'aliases': {ALIAS: {'is_write_index': True}},
}


class ImportProgress:
    def __init__(self, expected=None):
        self.expected = expected
        self.counts = Counter()
        self.seconds = Counter()
        self.start = self.last_report = monotonic()

    @contextmanager
    def measure(self, stage):
        start = monotonic()
        try:
            yield
        finally:
            self.seconds[stage] += monotonic() - start

    def report(self, phase, force=False):
        now = monotonic()
        if not force and now - self.last_report < 30:
            return
        self.last_report = now
        elapsed = now - self.start
        print(json.dumps({'phase': phase, 'elapsed_seconds': round(elapsed, 2),
                          'expected_input': self.expected, 'counts': dict(self.counts),
                          'published_per_second': round(self.counts['published'] / max(elapsed, .01), 2),
                          'stage_seconds': {key: round(value, 2) for key, value in self.seconds.items()}}),
              file=sys.stderr, flush=True)


def mysql_connection():
    return pymysql.connect(host='127.0.0.1', port=int(os.environ.get('GUOYUAN_MYSQL_PORT', '13306')),
                           user='guoyuan', password=os.environ['GUOYUAN_MYSQL_PASSWORD'],
                           database='guoyuan_data', charset='utf8mb4')


def object_store():
    return boto3.client('s3', endpoint_url='http://127.0.0.1:' + os.environ.get('GUOYUAN_S3_PORT', '18333'),
                        aws_access_key_id=os.environ.get('GUOYUAN_S3_ACCESS_KEY') or 'guoyuan',
                        aws_secret_access_key=os.environ['GUOYUAN_S3_SECRET_KEY'], region_name='us-east-1',
                        config=Config(s3={'addressing_style': 'path'}, request_checksum_calculation='when_required',
                                      response_checksum_validation='when_required'))


def archive_json(s3, key, value):
    payload = gzip.compress(json_bytes(value), mtime=0)
    checksum = sha256(payload).hexdigest()
    try:
        head = s3.head_object(Bucket=BUCKET, Key=key)
    except ClientError as error:
        if error.response['ResponseMetadata']['HTTPStatusCode'] != 404:
            raise
        s3.put_object(Bucket=BUCKET, Key=key, Body=payload, ContentType='application/json',
                      ContentEncoding='gzip', Metadata={'sha256': checksum})
        head = s3.head_object(Bucket=BUCKET, Key=key)
    if head['ContentLength'] != len(payload) or head['Metadata'].get('sha256') != checksum:
        raise ValueError(f'Archive checksum mismatch: {key}')


def load_json(s3, key):
    with closing(s3.get_object(Bucket=BUCKET, Key=key)['Body']) as body:
        return json.loads(gzip.decompress(body.read()))


def verify_source(cursor, s3, article, checked, *, raw_source=None):
    source_id = article['source_file_id']
    if source_id in checked:
        return checked[source_id]
    expected_key = source_object_key(article['source_name'], source_id)
    if expected_key != article['object_key']:
        raise ValueError('Original source identity mismatch')
    archive_path = PurePosixPath(expected_key)
    # SeaweedFS limits the length of individual path components in bytes.
    archive_key = (archive_path.with_name(f'{source_id}{archive_path.suffix}').as_posix()
                   if len(archive_path.name.encode('utf-8')) > 255 else expected_key)
    cursor.execute('SELECT object_key,size_bytes FROM source_file WHERE source_file_id=%s', (source_id,))
    row = cursor.fetchone()
    if not row:
        key = archive_key
        if raw_source is None:
            root = (ROOT / 'data').resolve()
            path = (root / article['source_name']).resolve()
            if not path.is_relative_to(root) or not path.is_file() or digest(path) != source_id:
                raise ValueError('Original source identity mismatch')
            size = path.stat().st_size
        else:
            if sha256(raw_source).hexdigest() != source_id:
                raise ValueError('Original source identity mismatch')
            size = len(raw_source)
        try:
            head = s3.head_object(Bucket=BUCKET, Key=key)
        except ClientError as error:
            if error.response['ResponseMetadata']['HTTPStatusCode'] != 404:
                raise
            if raw_source is not None:
                s3.put_object(Bucket=BUCKET, Key=key, Body=raw_source, ContentType='application/json',
                              Metadata={'sha256': source_id})
            else:
                s3.upload_file(str(path), BUCKET, key, ExtraArgs={'Metadata': {'sha256': source_id}},
                               Config=TransferConfig(multipart_threshold=64 * 1024 * 1024,
                                                     multipart_chunksize=64 * 1024 * 1024, max_concurrency=3))
        cursor.execute('''INSERT INTO source_file (source_file_id,source_name,object_key,size_bytes)
            VALUES (%s,%s,%s,%s)''', (source_id, article['source_name'], key, size))
    else:
        key, size = row
    head = s3.head_object(Bucket=BUCKET, Key=key)
    if key not in (expected_key, archive_key) or head['ContentLength'] != size or head['Metadata'].get('sha256') != source_id:
        raise ValueError('Original source archive mismatch')
    return key


def publisher_id(cursor, source, subject):
    if not subject or not subject.get('name'):
        return None
    cursor.execute('''INSERT INTO dim_publisher (source_type,subject_type,source_subject_key,display_name,handle)
        VALUES (%s,%s,%s,%s,%s) AS incoming ON DUPLICATE KEY UPDATE
        publisher_id=LAST_INSERT_ID(publisher_id),display_name=incoming.display_name,handle=incoming.handle''',
        (source, subject['type'], subject.get('key') or subject['name'], subject['name'], subject.get('handle')))
    return cursor.lastrowid


def asset_lookup(cursor):
    cursor.execute('SELECT asset_id,wind_code,name FROM dim_asset')
    names = defaultdict(set)
    for asset_id, code, name in cursor:
        for key in (code, name):
            names[key.strip().casefold()].add(asset_id)
    return {key: next(iter(ids)) for key, ids in names.items() if len(ids) == 1}


def save_excerpt(cursor, content_id, revision, sections):
    excerpt = next((section['text'] for section in sections if section['section_id'] == 'body'), '')
    excerpt = ' '.join(excerpt.split())
    if excerpt:
        excerpt = excerpt[:159] + '…' if len(excerpt) > 160 else excerpt
        cursor.execute('''INSERT INTO content_source_excerpt (content_id,detail_revision,excerpt)
            VALUES (%s,%s,%s) AS incoming ON DUPLICATE KEY UPDATE detail_revision=incoming.detail_revision,
            excerpt=incoming.excerpt''', (content_id, revision, excerpt))


def publish(connection, s3, article, job, version, result, assets, checked, progress=None, *, raw_source=None):
    parts = article_parts(article)
    source_identity = tuple(article[key] for key in SOURCE_KEYS)
    if result is None:
        result = {'summary': None, 'context_status': None, 'impacts': [],
                  'source_coverage': source_coverage(article, parts)}
    else:
        text = json.dumps(article_payload(article, parts), ensure_ascii=False)
        expected_job = identifier([version, source_identity, text, [image.get('object_key') for image in article.get('images', [])]])
        if expected_job != job:
            raise ValueError('Extraction input revision mismatch')
        for impact in result['impacts']:
            start, end = impact['evidence_ref']['char_span']
            if parts[impact['evidence_part']][start:end] != impact['evidence']:
                raise ValueError('Evidence no longer matches input')
    mapped = [{**impact, 'asset_id': assets.get(impact['asset_mention'].strip().casefold())}
              for impact in result['impacts']]
    with connection.cursor() as cursor:
        cursor.execute('SELECT detail_revision FROM dwd_content_item WHERE source_type=%s AND source_record_key=%s',
                       (article['source_type'], article['source_record_key']))
        old = cursor.fetchone()
        if job is None and old is not None:
            return None
        with progress.measure('source_archive') if progress else nullcontext():
            source_key = verify_source(cursor, s3, article, checked, raw_source=raw_source)
        source = {key: article.get(key) for key in (*SOURCE_KEYS, 'source_name', 'object_key', 'source_url',
                                                    'publisher', 'author', 'content_date', 'published_at')}
        source['object_key'] = source_key
        if 'received_at' in article:
            source['received_at'] = article['received_at']
        sections = [{'section_id': key, 'text': text} for key, text in parts.items()]
        images = article.get('images', [])
        detail = {'schema_version': 1, 'source': source, 'sections': sections, 'images': images,
                  'reconstructed_sections': [], 'source_coverage': result['source_coverage'],
                  'extraction_version': version, 'summary': result['summary'], 'context_status': result['context_status'],
                  'impacts': mapped}
        for field in ('extraction_method', 'summary_kind'):
            if field in result:
                detail[field] = result[field]
        revision = identifier(detail)
        prefix = f"content/{article['source_type']}/{identifier(article['source_record_key'])}"
        detail_key = f'{prefix}/details/{revision}.json.gz'
        with progress.measure('detail_archive') if progress else nullcontext():
            archive_json(s3, detail_key, detail)
        publisher = publisher_id(cursor, article['source_type'], article.get('publisher'))
        author = publisher_id(cursor, article['source_type'], article.get('author'))
        has_image = any(key.startswith('image:') for key in parts)
        has_body = bool(parts.get('body') or parts.get('quoted_post'))
        coverage = ('text_and_image' if has_body and has_image else 'image_only' if has_image else
                    'text' if has_body else 'link_only' if article.get('source_url') else 'metadata_only')
        cursor.execute('''INSERT INTO dwd_content_item (source_type,source_record_key,source_file_id,source_locator,
            publisher_id,author_id,source_url,title,source_coverage,detail_object_key,detail_revision,content_date,
            published_at,summary,context_status,extraction_version) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            AS incoming ON DUPLICATE KEY UPDATE content_id=LAST_INSERT_ID(content_id),source_file_id=incoming.source_file_id,
            source_locator=incoming.source_locator,publisher_id=incoming.publisher_id,author_id=incoming.author_id,
            source_url=incoming.source_url,title=incoming.title,source_coverage=incoming.source_coverage,
            detail_object_key=incoming.detail_object_key,detail_revision=incoming.detail_revision,content_date=incoming.content_date,
            published_at=incoming.published_at,summary=incoming.summary,context_status=incoming.context_status,
            extraction_version=incoming.extraction_version''',
            (*[article[key] for key in SOURCE_KEYS], publisher, author, article.get('source_url'), article.get('title'),
             coverage, detail_key, revision, article['content_date'], article.get('published_at'), result['summary'],
             result['context_status'], version))
        content_id = cursor.lastrowid
        save_excerpt(cursor, content_id, revision, sections)
        if old != (revision,):
            cursor.execute('DELETE FROM dwd_content_asset_impact WHERE content_id=%s', (content_id,))
            columns = ','.join(('content_id', 'asset_id', 'content_date', *IMPACT_FIELDS, 'evidence_ref'))
            placeholders = ','.join(['%s'] * (len(IMPACT_FIELDS) + 4))
            if mapped:
                cursor.executemany(f'INSERT INTO dwd_content_asset_impact ({columns}) VALUES ({placeholders})',
                    [(content_id, impact['asset_id'], article['content_date'], *(impact.get(k) for k in IMPACT_FIELDS),
                      json.dumps(impact['evidence_ref'], ensure_ascii=False)) for impact in mapped])
        if job is not None:
            input_revision = identifier({'source': source, 'sections': sections, 'images': images})
            result_key = f'{prefix}/extractions/{input_revision}/{version}/{identifier(result)}.json.gz'
            with progress.measure('extraction_archive') if progress else nullcontext():
                archive_json(s3, result_key, result)
            reasons = review_reasons(article, result)
            cursor.execute('''INSERT INTO content_extraction_run (job_key,content_id,input_revision,extraction_version,result_object_key,status,review_reasons)
                VALUES (%s,%s,%s,%s,%s,%s,%s) AS incoming ON DUPLICATE KEY UPDATE
                status=incoming.status,review_reasons=incoming.review_reasons''',
                (job, content_id, input_revision, version, result_key, 'needs_review' if reasons else 'validated', json.dumps(reasons)))
        cursor.execute('''INSERT INTO content_index_pending (content_id,detail_revision) VALUES (%s,%s)
            AS incoming ON DUPLICATE KEY UPDATE detail_revision=incoming.detail_revision''', (content_id, revision))
    with progress.measure('publish_commit') if progress else nullcontext():
        connection.commit()
    checked[article['source_file_id']] = source_key
    return len(mapped)


def search_request(method, path, payload=None, bulk=False):
    # Local pilot reuses the existing Elasticsearch container on the Compose network.
    command = ['docker', 'compose', 'exec', '-T', 'openmetadata-search', 'curl', '-sS', '-X', method,
               'http://127.0.0.1:9200' + path, '-w', '\n%{http_code}']
    if payload is not None:
        command += ['-H', 'Content-Type: application/x-ndjson' if bulk else 'Content-Type: application/json',
                    '--data-binary', '@-']
    process = subprocess.run(command, cwd=ROOT, input=payload, capture_output=True, check=True)
    body, status = process.stdout.rsplit(b'\n', 1)
    return int(status), json.loads(body) if body else None


def ensure_index():
    status, _ = search_request('GET', '/' + INDEX)
    if status == 404:
        status, result = search_request('PUT', '/' + INDEX, json_bytes(INDEX_MAPPING))
        if status != 200 or not result.get('acknowledged'):
            raise RuntimeError('Could not create content index')
    elif status != 200:
        raise RuntimeError(f'Content index check returned {status}')


def index_pending(connection, s3, batch_size=100, progress=None):
    with progress.measure('index_setup') if progress else nullcontext():
        ensure_index()
    count = 0
    while True:
        with connection.cursor() as cursor:
            cursor.execute('''SELECT i.content_id,i.detail_revision,i.detail_object_key,i.source_type,
                i.publisher_id,i.author_id,i.content_date,i.published_at,i.title,i.summary,i.context_status
                FROM content_index_pending p JOIN dwd_content_item i ON i.content_id=p.content_id LIMIT %s''', (batch_size,))
            rows = cursor.fetchall()
        if not rows:
            with progress.measure('index_refresh') if progress else nullcontext():
                status, response = search_request('POST', '/' + ALIAS + '/_refresh')
                if status != 200 or response.get('_shards', {}).get('failed') != 0:
                    raise RuntimeError('Content index refresh failed')
            return count
        lines = []
        for content_id, revision, key, source, publisher, author, day, published_at, title, summary, context in rows:
            with progress.measure('index_object_read') if progress else nullcontext():
                detail = load_json(s3, key)
            if identifier(detail) != revision:
                raise ValueError('Detail revision mismatch')
            parts = {section['section_id']: section['text'] for section in detail['sections']}
            impacts = detail['impacts']
            document = {'content_id': str(content_id), 'detail_revision': revision, 'source_type': source,
                        'publisher_id': str(publisher) if publisher else None, 'author_id': str(author) if author else None,
                        'content_date': day.isoformat(), 'published_at': published_at.isoformat() if published_at else None,
                        'title': title, 'summary': summary, 'context_status': context,
                        'body': '\n'.join(parts[k] for k in ('body', 'quoted_post') if k in parts),
                        'ocr_text': '\n'.join(text for k, text in parts.items() if k.startswith('image:')),
                        'asset_ids': sorted({str(i['asset_id']) for i in impacts if i['asset_id'] is not None}),
                        'impacts': [{k: (str(i[k]) if k == 'asset_id' and i[k] is not None else i.get(k))
                                     for k in ('asset_id', 'asset_mention', 'asset_type', 'direction', 'statement_type')}
                                    for i in impacts]}
            lines.extend((json_bytes({'index': {'_id': str(content_id)}}), json_bytes(document)))
        with progress.measure('index_bulk') if progress else nullcontext():
            status, response = search_request('POST', '/' + ALIAS + '/_bulk', b'\n'.join(lines) + b'\n', bulk=True)
        if status != 200 or len(response.get('items', [])) != len(rows):
            raise RuntimeError('Content bulk index failed')
        failures = 0
        with connection.cursor() as cursor:
            for row, item in zip(rows, response['items']):
                content_id, revision = row[:2]
                if item['index']['status'] in (200, 201):
                    cursor.execute('DELETE FROM content_index_pending WHERE content_id=%s AND detail_revision=%s',
                                   (content_id, revision))
                    count += 1
                else:
                    failures += 1
        connection.commit()
        if progress:
            progress.counts['indexed'] += len(rows) - failures
            progress.report('index')
        if failures:
            raise RuntimeError(f'{failures} index writes remain pending')


def synchronize(connection, s3, progress):
    progress.report('index_start', force=True)
    with progress.measure('index_total'):
        index_pending(connection, s3, batch_size=500, progress=progress)
    progress.report('index_complete', force=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--state', type=Path, help='SQLite database of validated extraction results')
    mode.add_argument('--base-only', action='store_true', help='Import missing records from source fields without extraction')
    parser.add_argument('--expected-records', type=int, help='Expected number of input lines')
    parser.add_argument('--index-window', type=int, default=20_000, help='Synchronize search after this many new rows')
    args = parser.parse_args()
    if args.index_window < 1 or (args.expected_records is not None and args.expected_records < 1):
        parser.error('Expected records and index window must be positive')
    if args.state and not args.state.is_file():
        parser.error('--state must exist')
    s3 = object_store()
    progress = ImportProgress(args.expected_records)
    counts = progress.counts
    state_context = closing(sqlite3.connect(args.state)) if args.state else nullcontext()
    with mysql_connection() as connection, state_context as state:
        with connection.cursor() as cursor:
            cursor.execute("SELECT GET_LOCK('guoyuan-content-import',0)")
            if cursor.fetchone()[0] != 1:
                raise RuntimeError('Another content import is running')
            for file in ('002_content.sql', '003_content_preview.sql'):
                for statement in (ROOT / 'deploy/init/mysql' / file).read_text().split(';'):
                    if statement.strip():
                        cursor.execute(statement)
            assets = asset_lookup(cursor)
        if state is not None:
            state.execute('CREATE INDEX IF NOT EXISTS extraction_source_lookup ON extraction (source_type,source_record_key,source_file_id,source_locator)')
            state.commit()
        checked = {}
        published_before_index = 0
        progress.report('start', force=True)
        with args.input.open(encoding='utf-8') as stream:
            for line in stream:
                with progress.measure('publish_total'):
                    article = json.loads(line)
                    counts['read'] += 1
                    job = version = result = None
                    if state is not None:
                        rows = state.execute('''SELECT job_key,extraction_version,result_json FROM extraction
                            WHERE source_type=? AND source_record_key=? AND source_file_id=? AND source_locator=?
                            AND result_json IS NOT NULL''', tuple(article[key] for key in SOURCE_KEYS)).fetchall()
                        if not rows:
                            counts['without_result'] += 1
                            continue
                        if len(rows) != 1:
                            raise ValueError('Use one extraction version per source record in the state database')
                        job, version, data = rows[0]
                        result = json.loads(data)
                    published = publish(connection, s3, article, job, version, result, assets, checked, progress)
                    if published is None:
                        counts['existing'] += 1
                    else:
                        counts['published'] += 1
                        if state is not None:
                            counts['impacts'] += published
                progress.report('publish')
                if counts['published'] - published_before_index >= args.index_window:
                    synchronize(connection, s3, progress)
                    published_before_index = counts['published']
        synchronize(connection, s3, progress)
        if args.expected_records is not None and counts['read'] != args.expected_records:
            raise RuntimeError(f"Expected {args.expected_records} input records, read {counts['read']}")
        progress.report('complete', force=True)
    print(json.dumps(dict(counts), ensure_ascii=False))


if __name__ == '__main__':
    main()
