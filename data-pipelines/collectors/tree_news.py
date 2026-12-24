"""Normalize captured Tree News messages and publish them through the content importer."""
import argparse
import json
import logging
import re
import sys
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from time import monotonic, sleep
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'data-pipelines/ingest'), str(ROOT / 'data-pipelines/cleaning/资讯数据')]
from extract_content import article_parts, article_payload, validate
from history_manifest import source_object_key
from import_content import (
    SOURCE_KEYS,
    identifier,
    index_pending,
    mysql_connection,
    object_store,
    publish,
)
from route_news import ASSET_TYPES, excerpt
from tree_news_logging import LOG_DIR, configure_logging

logger = logging.getLogger("tree_news.importer")

# The dictionary currently represents Bitcoin with its Binance USDT spot series.
ASSET_ALIASES = {'BTCUSDT.BIN': ('BTC', 'Bitcoin', '比特币', 'BTCUSDT', 'BTC/USDT')}
IMPORT_LOCK = 'guoyuan-content-import'


def text(value):
    if isinstance(value, str):
        return value.strip() or None
    return None


def web_url(value):
    value = text(value)
    if value:
        try:
            parsed = urlsplit(value)
            if parsed.scheme in {'http', 'https'} and parsed.hostname:
                return value
        except ValueError:
            pass
    return None


def normalize(record, raw_source):
    payload = record.get('payload')
    if not isinstance(payload, dict):
        raise TypeError('invalid_payload')
    event_id = text(payload.get('_id'))
    if not event_id or len(event_id) > 250:
        raise ValueError('invalid_event_id')
    title, body = text(payload.get('title')), text(payload.get('body'))
    if not (title or body):
        raise ValueError('missing_title_and_body')
    source_time = payload.get('time')
    # Reject seconds, strings and booleans rather than silently shifting the event to 1970.
    if type(source_time) is not int or not 10**12 <= source_time < 10**13:
        raise ValueError('invalid_epoch_milliseconds')
    published = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(milliseconds=source_time)
    try:
        received = datetime.fromisoformat(record['received_at'])
        if received.utcoffset() is None:
            raise ValueError('missing_timezone')
        received = received.astimezone(UTC)
    except (KeyError, TypeError, ValueError, OverflowError):
        raise ValueError('invalid_received_at') from None
    source = text(payload.get('source')) or text(record.get('source')) or 'Tree News'
    if len(source) > 255:
        raise ValueError('invalid_publisher')
    source_id = sha256(raw_source).hexdigest()
    day = published.date().isoformat()
    source_name = f'tree-news/{day}/{identifier(event_id)}.json'
    image = web_url(payload.get('image'))
    return {
        'source_type': 'news', 'source_record_key': f'tree:{event_id}',
        'source_file_id': source_id, 'source_name': source_name,
        'source_locator': f'tree:{event_id}', 'object_key': source_object_key(source_name, source_id),
        'content_date': day, 'published_at': published.replace(tzinfo=None).isoformat(sep=' ', timespec='microseconds'),
        'received_at': received.isoformat(timespec='microseconds'),
        'title': title, 'body': body, 'source_url': web_url(payload.get('link')) or web_url(payload.get('url')),
        'publisher': {'key': f'tree:{source}' if len(source) <= 250 else f'tree:{identifier(source)}',
                      'name': source, 'type': 'organization'},
        'images': [{'source_urls': [image], 'status': 'pending'}] if image else [],
    }


def load_assets(cursor):
    assets = {}
    cursor.execute('SELECT asset_id,wind_code,name,asset_class FROM dim_asset')
    candidates = defaultdict(set)
    for asset_id, code, name, kind in cursor:
        for term in (code, name, *ASSET_ALIASES.get(code, ())):
            if term.strip():
                candidates[term.casefold()].add((asset_id, term, ASSET_TYPES.get(kind, 'other')))
    terms = []
    for key, matches in candidates.items():
        if len({match[0] for match in matches}) == 1:
            asset_id, term, kind = min(matches)
            assets[key] = asset_id
            terms.append((term, kind))
    return assets, sorted(terms, key=lambda term: (-len(term[0]), term))


def extract_locally(article, assets, terms):
    parts = article_parts(article)
    impacts = []
    matched = set()
    for term, kind in terms:
        asset_id = assets[term.casefold()]
        if asset_id in matched:
            continue
        pattern = re.escape(term)
        if term[0].isascii() and term[0].isalnum():
            pattern = r'(?<![A-Za-z0-9_])' + pattern
        if term[-1].isascii() and term[-1].isalnum():
            pattern += r'(?![A-Za-z0-9_])'
        for part, value in parts.items():
            match = re.search(pattern, value, re.IGNORECASE)
            if match:
                evidence = match.group()
                impacts.append({'asset_mention': evidence, 'asset_type': kind, 'direction': 'unknown',
                                'statement_type': 'mention', 'evidence_part': part, 'evidence': evidence})
                matched.add(asset_id)
                break
    summary = excerpt(parts.get('title', ''), parts.get('body', '')) or parts['body']
    if len(summary) > 150:
        summary = summary[:149] + '…'
    result = validate({'summary': summary, 'context_status': 'complete' if parts.get('body') else 'missing_context',
                       'impacts': impacts}, article, parts)
    result.update(extraction_method='local_rules', summary_kind='source_excerpt')
    return result


def read_news(stream, follow, counts):
    """Read complete capture lines, leaving an unfinished line for the next read."""
    while True:
        batch = []
        for _ in range(100):
            position = stream.tell()
            raw = stream.readline()
            if not raw or (follow and not raw.endswith(b'\n')):
                stream.seek(position)
                break
            try:
                record = json.loads(raw)
                if not isinstance(record, dict):
                    raise TypeError('invalid_record')
                if record.get('kind') != 'news':
                    counts['non_news'] += 1
                    continue
                batch.append((normalize(record, raw), raw))
                counts['parsed'] += 1
            except (TypeError, ValueError, UnicodeError) as error:
                counts['rejected'] += 1
                logger.warning('capture_rejected byte_offset=%d reason=%s', position, error)
        yield batch
        if not raw or (follow and not raw.endswith(b'\n')):
            if not follow:
                return
            sleep(1)


@contextmanager
def import_lock(connection):
    with connection.cursor() as cursor:
        while True:
            cursor.execute('SELECT GET_LOCK(%s,10)', (IMPORT_LOCK,))
            status = cursor.fetchone()[0]
            if status == 1:
                break
            if status is None:
                raise RuntimeError('Could not acquire the content import lock')
            logger.info('waiting_for_content_import_lock')
    try:
        yield
    finally:
        connection.rollback()
        with connection.cursor() as cursor:
            cursor.execute('SELECT RELEASE_LOCK(%s)', (IMPORT_LOCK,))


def import_batch(connection, s3, batch, counts):
    started = monotonic()
    with import_lock(connection), connection.cursor() as cursor:
        assets, terms = load_assets(cursor)
        version = identifier({'method': 'tree_local_rules', 'version': 1, 'terms': terms})
        for article, raw in batch:
            cursor.execute('SELECT content_id FROM dwd_content_item WHERE source_type=%s AND source_record_key=%s',
                           (article['source_type'], article['source_record_key']))
            if cursor.fetchone():
                counts['existing'] += 1
                logger.info('duplicate_skipped event_id=%r', article['source_record_key'])
                continue
            result = extract_locally(article, assets, terms)
            parts = article_parts(article)
            source_identity = tuple(article[key] for key in SOURCE_KEYS)
            payload = json.dumps(article_payload(article, parts), ensure_ascii=False)
            job = identifier([version, source_identity, payload, [image.get('object_key') for image in article['images']]])
            try:
                impacts = publish(connection, s3, article, job, version, result, assets, {}, raw_source=raw)
            except Exception as error:
                logger.error('publish_failed event_id=%r error_type=%s', article['source_record_key'], type(error).__name__)
                raise
            counts['published'] += 1
            counts['asset_impacts'] += impacts
            logger.info('published event_id=%r published_at_utc=%s received_at=%s asset_impacts=%d',
                        article['source_record_key'], article['published_at'], article['received_at'], impacts)
        cursor.execute('SELECT 1 FROM content_index_pending LIMIT 1')
        if cursor.fetchone():
            try:
                indexed = index_pending(connection, s3)
            except Exception as error:
                logger.error('index_sync_failed error_type=%s', type(error).__name__)
                raise
            counts['indexed'] += indexed
            logger.info('index_sync_complete indexed=%d', indexed)
    logger.info('batch_complete records=%d elapsed_seconds=%.3f counts=%s', len(batch), monotonic() - started, dict(counts))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='Tree WebSocket JSONL capture')
    parser.add_argument('--follow', action='store_true', help='Wait for appended complete records')
    parser.add_argument('--dry-run', action='store_true', help='Print normalized records locally without importing')
    parser.add_argument('--log-file', type=Path, default=LOG_DIR / 'importer.log', help='Operation log file')
    args = parser.parse_args()
    configure_logging(logger, args.log_file)
    counts = Counter()
    started = last_progress = monotonic()
    logger.info('import_start input=%s follow=%s dry_run=%s', args.input.resolve(), args.follow, args.dry_run)
    try:
        with args.input.open('rb') as stream:
            if args.dry_run:
                for batch in read_news(stream, args.follow, counts):
                    for article, _ in batch:
                        print(json.dumps(article, ensure_ascii=False), flush=True)
                        counts['normalized'] += 1
                    if batch or monotonic() - last_progress >= 60:
                        logger.info('parse_progress offset=%d counts=%s', stream.tell(), dict(counts))
                        last_progress = monotonic()
            else:
                with mysql_connection() as connection:
                    s3 = object_store()
                    first = True
                    for batch in read_news(stream, args.follow, counts):
                        # Retrying a capture also retries any previously pending index writes.
                        if batch or first:
                            import_batch(connection, s3, batch, counts)
                            first = False
                        if batch or monotonic() - last_progress >= 60:
                            logger.info('import_progress offset=%d counts=%s', stream.tell(), dict(counts))
                            last_progress = monotonic()
    except KeyboardInterrupt:
        logger.info('import_interrupted')
    except Exception as error:
        logger.error('import_failed error_type=%s counts=%s', type(error).__name__, dict(counts))
        raise
    finally:
        logger.info('import_stop elapsed_seconds=%.3f counts=%s', monotonic() - started, dict(counts))


if __name__ == '__main__':
    main()
