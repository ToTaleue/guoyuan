"""Create local, evidence-linked news results and optional candidates for paid enrichment."""
import argparse
import csv
import json
import re
import sqlite3
from collections import Counter
from contextlib import closing
from pathlib import Path

from extract_content import article_parts, article_payload, validate
from history_manifest import identifier
from clean_content import write_jsonl

ROOT = Path(__file__).resolve().parents[3]
ASSET_FILE = ROOT / 'cleaned-data/warehouse/dwd_asset_daily/dim_asset.csv'
SHORT_MAX = 500
TEMPLATE = re.compile(r'融资买入|融券卖出|主力净(?:买入|卖出|流入|流出)|大宗交易|龙虎榜|融资余额|北向资金|资金流向|涨停|跌停')
MACRO = re.compile(r'美联储|欧洲央行|日本央行|央行降准|降息|加息|非农|消费者价格指数|CPI|PPI|PMI|通胀|国债收益率|黄金期货|国际油价|布伦特原油|比特币|美元指数|标普500|纳斯达克|道琼斯', re.I)
ASSET_TYPES = {'中国权益': 'index', '全球权益': 'index', '大宗商品': 'commodity',
               '外汇': 'fx', '全球债券': 'rate_bond', '另类': 'crypto'}
SOURCE_KEYS = ('source_type', 'source_record_key', 'source_file_id', 'source_locator')


def read_assets(path):
    with path.open(encoding='utf-8-sig') as stream:
        return sorted({(row[field], ASSET_TYPES.get(row['asset_class'], 'other'))
                       for row in csv.DictReader(stream) for field in ('name', 'wind_code') if row[field]})


def mentions(parts, assets):
    impacts = []
    folded = {key: text.casefold() for key, text in parts.items()}
    for name, kind in assets:
        for key, text in parts.items():
            index = folded[key].find(name.casefold())
            if index < 0:
                continue
            evidence = text[index:index + len(name)]
            if evidence.casefold() != name.casefold():
                continue
            impacts.append({'asset_mention': evidence, 'asset_type': kind, 'direction': 'unknown',
                            'statement_type': 'mention', 'evidence_part': key, 'evidence': evidence,
                            'attribution': None, 'horizon_text': None, 'condition_text': None})
            break
    return impacts


def excerpt(title, body):
    if body and len(body) <= 150:
        return body
    first = re.split(r'(?<=[。！？!?])|\n', body, maxsplit=1)[0].strip() if body else ''
    return first if first and len(first) <= 150 else title or None


def local_result(article, parts, impacts):
    summary = excerpt(parts.get('title', ''), parts.get('body', ''))
    if not summary:
        return None
    result = validate({'summary': summary, 'context_status': 'complete' if parts.get('body') else 'missing_context',
                       'impacts': impacts}, article, parts)
    result.update(extraction_method='local_rules', summary_kind='source_excerpt')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--assets', type=Path, default=ASSET_FILE)
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--candidates', type=Path, required=True)
    parser.add_argument('--limit', type=int, help='Limit source records for a local trial')
    args = parser.parse_args()
    if args.limit is not None and args.limit <= 0:
        parser.error('--limit must be positive')
    assets = read_assets(args.assets)
    version = identifier({'method': 'local_news_rules', 'version': 1, 'assets': assets})
    counts = Counter()
    args.state.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(args.state)) as state, args.input.open(encoding='utf-8') as stream, \
            args.candidates.open('w', encoding='utf-8') as candidates:
        state.execute('''CREATE TABLE IF NOT EXISTS extraction (
            job_key TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_record_key TEXT NOT NULL,
            source_file_id TEXT NOT NULL, source_locator TEXT NOT NULL, extraction_version TEXT NOT NULL,
            result_json TEXT, error TEXT)''')
        for line in stream:
            article = json.loads(line)
            if article['source_type'] != 'news':
                continue
            if args.limit is not None and counts['read'] >= args.limit:
                break
            counts['read'] += 1
            parts = article_parts(article)
            impacts = mentions(parts, assets)
            title, body = parts.get('title', ''), parts.get('body', '')
            if len(re.sub(r'\s+', '', body)) > SHORT_MAX and not TEMPLATE.search(title) and (impacts or MACRO.search(title)):
                write_jsonl(candidates, article)
                counts['paid_candidate'] += 1
            source = tuple(article[key] for key in SOURCE_KEYS)
            text = json.dumps(article_payload(article, parts), ensure_ascii=False)
            job = identifier([version, source, text, [image.get('object_key') for image in article.get('images', [])]])
            if state.execute('SELECT 1 FROM extraction WHERE job_key=? AND result_json IS NOT NULL', (job,)).fetchone():
                counts['cached'] += 1
                continue
            result = local_result(article, parts, impacts)
            if result is None:
                counts['without_excerpt'] += 1
                continue
            state.execute('INSERT OR REPLACE INTO extraction VALUES (?,?,?,?,?,?,?,?)',
                          (job, *source, version, json.dumps(result, ensure_ascii=False), None))
            counts['local_extracted'] += 1
            counts['asset_mentions'] += len(result['impacts'])
            if counts['local_extracted'] % 1000 == 0:
                state.commit()
        state.commit()
    print(json.dumps(dict(counts), ensure_ascii=False))


if __name__ == '__main__':
    main()
