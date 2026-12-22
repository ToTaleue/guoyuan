import argparse
import csv
import json
import re
import sys
from collections import Counter
from datetime import date, datetime
from hashlib import sha256
from html.parser import HTMLParser
from itertools import islice
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'data-pipelines/ingest'))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / '指标数据'))
from history_manifest import digest, source_object_key
from clean_indicators import observation_day, read_workbook

NEWS = (Path('新闻/无标题.csv'), Path('新闻.csv'))
REPORTS = Path('全球资金信息摘要')
BLOCK_TAGS = {'p', 'div', 'br', 'li', 'tr', 'section', 'blockquote', 'h1', 'h2', 'h3', 'h4'}
HIDDEN_TAGS = {'script', 'style', 'template'}


class ArticleHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.images = []
        self.hidden = []

    def handle_starttag(self, tag, attrs):
        if tag in HIDDEN_TAGS:
            self.hidden.append(tag)
        if self.hidden:
            return
        if tag in BLOCK_TAGS:
            self.parts.append('\n')
        if tag == 'img':
            attrs = dict(attrs)
            urls = list(dict.fromkeys(attrs[key] for key in ('data-src', 'src') if attrs.get(key)))
            if urls:
                self.images.append({'source_urls': urls, 'alt': attrs.get('alt'), 'status': 'pending'})

    def handle_endtag(self, tag):
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
            return
        if tag in BLOCK_TAGS:
            self.parts.append('\n')
        elif tag in {'td', 'th'}:
            self.parts.append('\t')

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def optional_text(value):
    return value.strip() or None


def source_info(root, path):
    name = path.relative_to(root).as_posix()
    checksum = digest(path)
    return {'source_file_id': checksum, 'source_name': name, 'object_key': source_object_key(name, checksum)}


def record(source_type, key, day, publisher, *, title=None, body=None, url=None, images=None, **extra):
    if not key:
        raise ValueError('missing_source_record_key')
    return {
        'source_type': source_type, 'source_record_key': key, 'content_date': day.isoformat(),
        'published_at': None, 'title': title, 'body': body, 'source_url': url,
        'publisher': publisher, 'images': images or [], **extra,
    }


def news(row):
    if len(row) != 11:
        raise ValueError('unexpected_news_column_count')
    key, title, raw_body, publisher = row[:4]
    parser = ArticleHTML()
    if re.search(r'<[a-zA-Z][\w-]*(?:\s|/?>)', raw_body):
        parser.feed(raw_body)
        parser.close()
        body = '\n'.join(line.strip() for line in ''.join(parser.parts).splitlines() if line.strip())
    else:
        body = raw_body.strip()
    return record('news', key.strip(), date.fromisoformat(row[9]),
                  {'key': publisher, 'name': publisher, 'type': 'organization'},
                  title=optional_text(title), body=optional_text(body), images=parser.images,
                  security_mentions=json.loads(row[6]) if row[6].strip() else [])


def x_post(row):
    if None in row or any(value is None for value in row.values()):
        raise ValueError('unexpected_x_post_column_count')
    publisher = {'key': row['twitter_user_id'], 'name': row['author_display_name'],
                 'handle': row['user_name'], 'type': 'account'}
    source_time = row['created_at_twitter']
    day = datetime.strptime(source_time, '%Y/%m/%d %H:%M:%S').date()
    quote = json.loads(row['quoted_tweet_raw']) if row['quoted_tweet_raw'] else None
    return record('x_post', row['tweet_id'], day, publisher,
                  body=optional_text(row['text']), url=optional_text(row['url']),
                  author=publisher, source_time=source_time, tweet_type=row['tweet_type'], quoted_post=quote)


def wechat(cells, date1904):
    day = observation_day(*cells['A'], date1904)
    url, title, publisher = (cells[column][1].strip() for column in 'BCD')
    parsed = urlsplit(url)
    if parsed.scheme not in {'http', 'https'} or parsed.hostname != 'mp.weixin.qq.com':
        raise ValueError('invalid_wechat_url')
    account = parse_qs(parsed.query).get('__biz', [None])[0]
    return record('wechat', sha256(url.encode()).hexdigest(), day,
                  {'key': account, 'name': publisher, 'type': 'account'}, title=optional_text(title), url=url)


def report_truncation(body):
    ending = (body or '').rstrip()
    if not ending:
        return {}
    # A dangling verb or quantity introducer is stronger evidence than punctuation alone.
    if re.search(r'(?:录得|达到|增至|降至|上升至|下降至|分别为|约为|同比为|包括|例如)$', ending):
        return {'source_truncated': True, 'possible_truncation': True}
    if ending[-1] not in '。！？.!?」”】）)]：:':
        return {'possible_truncation': True}
    return {}


def research_report(path, source_name):
    match = re.fullmatch(r'(\d{4}-\d{2}-\d{2})-([^-]+)-(.+)', path.stem)
    if match is None:
        raise ValueError('invalid_report_filename')
    day, publisher, title = match.groups()
    body = optional_text(path.read_text(encoding='utf-8-sig'))
    return record('research_report', sha256(Path(source_name).relative_to(REPORTS).as_posix().encode()).hexdigest(),
                  date.fromisoformat(day), {'key': publisher, 'name': publisher, 'type': 'organization'},
                  title=title, body=body, body_format='markdown', **report_truncation(body))


def csv_input(root, path, adapter, has_header=False):
    info = source_info(root, path)
    with path.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream, strict=True) if has_header else csv.reader(stream, strict=True)
        for number, row in enumerate(reader, 1):
            yield info, f'csv:{number}', adapter, (row,)


def wechat_input(root):
    path = root / '公众号.xlsx'
    info = source_info(root, path)
    with ZipFile(path) as book:
        for sheet, date1904, rows in read_workbook(book):
            if tuple(rows[0][1].get(column, ('', ''))[1] for column in 'ABCD') != ('日期', '链接', '文章标题', '相关方'):
                raise ValueError(f'Unexpected WeChat header in {sheet}')
            for row_number, cells in rows[1:]:
                yield info, f'{sheet}!{row_number}', wechat, (cells, date1904)


def report_input(root):
    for path in sorted((root / REPORTS).rglob('*.md')):
        info = source_info(root, path)
        yield info, info['source_name'], research_report, (path, info['source_name'])


def write_jsonl(stream, row):
    stream.write(json.dumps(row, ensure_ascii=False, separators=(',', ':')) + '\n')


def clean(sources, output, limit):
    report = {}
    seen = set()
    with (output / 'content.jsonl').open('w', encoding='utf-8') as content, \
            (output / 'rejected.jsonl').open('w', encoding='utf-8') as rejected:
        for source_type, rows in sources.items():
            counts = Counter(read=0, accepted=0, duplicate=0, rejected=0, without_body=0, with_images=0)
            for info, locator, adapter, args in islice(rows, limit):
                counts['read'] += 1
                try:
                    item = adapter(*args)
                except (ValueError, KeyError) as error:
                    reason = str(error) if type(error) is ValueError else type(error).__name__
                    write_jsonl(rejected, {**info, 'source_locator': locator, 'reason': reason})
                    counts['rejected'] += 1
                    continue
                key = source_type, item['source_record_key']
                if key in seen:
                    write_jsonl(rejected, {**info, 'source_locator': locator, 'reason': 'duplicate_source_key'})
                    counts['duplicate'] += 1
                    continue
                seen.add(key)
                write_jsonl(content, {**item, **info, 'source_locator': locator})
                counts['accepted'] += 1
                counts['without_body'] += not item['body']
                counts['with_images'] += bool(item['images'])
            if not counts['read']:
                raise ValueError(f'No input rows found for {source_type}')
            report[source_type] = dict(counts)
    (output / 'quality.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return report


def main():
    parser = argparse.ArgumentParser(description='Normalize local news, X posts, WeChat indexes and report Markdown.')
    parser.add_argument('--data-root', type=Path, default=ROOT / 'data')
    parser.add_argument('--output', type=Path, required=True, help='New output directory')
    parser.add_argument('--source', action='append', choices=('news', 'x_post', 'wechat', 'research_report'))
    parser.add_argument('--limit', type=int, help='Read at most this many rows per source')
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error('--limit must be positive')
    if args.output.exists():
        parser.error('--output already exists')
    root = args.data_root.resolve()
    news_path = next((root / name for name in NEWS if (root / name).is_file()), root / NEWS[0])
    sources = {
        'news': csv_input(root, news_path, news),
        'x_post': csv_input(root, root / '科技.csv', x_post, has_header=True),
        'wechat': wechat_input(root),
        'research_report': report_input(root),
    }
    selected = args.source or sources.keys()
    csv.field_size_limit(sys.maxsize)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.parent) as temp:
        output = Path(temp) / 'result'
        output.mkdir()
        report = clean({name: sources[name] for name in selected}, output, args.limit)
        output.rename(args.output)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
