"""Select stored extraction results for semantic review without calling the model."""
import argparse
import json
import re
import sqlite3
from collections import Counter
from contextlib import closing
from pathlib import Path

FX_CURRENCY = r'(?:USD|EUR|JPY|CHF|GBP|CNH|CNY|AUD|CAD|NZD|HKD)'
FX_PAIR = re.compile(rf'(?<![A-Z]){FX_CURRENCY}\s*[/_-]?\s*{FX_CURRENCY}(?![A-Z])', re.I)


def review_reasons(article, result):
    reasons = {issue['reason'] for issue in result.get('quality_issues', [])
               if issue['reason'] in {'possible_compound_asset', 'summary_over_limit'}}
    if result.get('dropped_impacts'):
        reasons.add('dropped_impacts')
    if any(image.get('content_role') == 'decorative_candidate' for image in article.get('images', [])):
        reasons.add('decorative_candidate')
    if article['source_type'] == 'research_report':
        reasons.add('research_report')
    if article['source_type'] == 'wechat' and len(article.get('body') or '') > 4000:
        reasons.add('long_wechat')
    if any(impact['asset_type'] == 'fx' and impact['direction'] in {'bullish', 'bearish'}
           and FX_PAIR.search(impact['asset_mention']) for impact in result['impacts']):
        reasons.add('directional_fx_pair')
    return sorted(reasons)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if not args.state.is_file():
        parser.error('--state must be an existing extraction database')
    counts = Counter()
    with closing(sqlite3.connect(args.state)) as connection, args.input.open(encoding='utf-8') as stream, \
            args.output.open('w', encoding='utf-8') as output:
        connection.execute('''CREATE INDEX IF NOT EXISTS extraction_source_lookup
            ON extraction (source_type, source_record_key, source_file_id, source_locator)''')
        connection.commit()
        for line in stream:
            article = json.loads(line)
            rows = connection.execute("""SELECT job_key, extraction_version, result_json FROM extraction
                WHERE source_type = ? AND source_record_key = ? AND source_file_id = ? AND source_locator = ?
                AND result_json IS NOT NULL""", tuple(article[key] for key in
                ('source_type', 'source_record_key', 'source_file_id', 'source_locator'))).fetchall()
            if len(rows) > 1:
                raise ValueError('Multiple extraction versions found; use an isolated evaluation state file')
            if rows:
                job, version, data = rows[0]
                counts['evaluated'] += 1
                reasons = review_reasons(article, json.loads(data))
            else:
                job = version = None
                reasons = ['decorative_candidate'] if any(
                    image.get('content_role') == 'decorative_candidate' for image in article.get('images', [])) else []
            if reasons:
                counts['selected'] += 1
                counts.update(reasons)
                output.write(json.dumps({'job_key': job, 'extraction_version': version,
                    'source_type': article['source_type'], 'source_record_key': article['source_record_key'],
                    'sample_id': article.get('sample_id'), 'reasons': reasons}, ensure_ascii=False) + '\n')
    print(json.dumps(dict(counts), ensure_ascii=False))


if __name__ == '__main__':
    main()
