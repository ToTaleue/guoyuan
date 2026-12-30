"""Select a bounded daily historical news feed using deterministic local rules."""
import bisect
import csv
import hashlib
import json
from collections import defaultdict
from datetime import date

from .news_matching import ASSET_ALIASES, asset_pattern

LIMIT = 8
HIGH = ("熔断", "暴跌", "闪崩", "大幅拉升", "地缘冲突", "战争", "crash", "circuit breaker", "surge")
MEDIUM = ("央行", "利率", "降息", "加息", "CPI", "通胀", "非农", "PMI", "关税", "贸易摩擦", "美联储",
          "Federal Reserve", "rate cut", "rate hike", "inflation", "payrolls", "tariff", "trade war")
NEGATIVE = ("暴跌", "闪崩", "熔断", "战争", "地缘冲突", "crash", "circuit breaker")
DOWN = ("下跌", "下调", "亏损", "加息", "衰退", "贸易摩擦", "制裁", "rate hike", "recession", "selloff")
UP = ("上涨", "大幅拉升", "降息", "增长", "反弹", "利好", "rate cut", "rally", "surge")


def asset_terms(catalog, codes):
    candidates = defaultdict(set)
    for key, item in catalog.items():
        code = item.get("wind_code", key)
        asset_id = item.get("asset_id") if str(item.get("asset_id", "")).isdigit() else None
        for term in (code, item.get("name"), item.get("display_name"), *ASSET_ALIASES.get(code, ())):
            if term and term.strip():
                candidates[term.casefold()].add((code, asset_id))
    for code in codes:
        if code.casefold() not in candidates:
            candidates[code.casefold()].add((code, None))
    return [(asset_pattern(term), next(iter(matches))) for term, matches in sorted(candidates.items())
            if len(matches) == 1]


def text(value, length):
    return " ".join(str(value or "").split())[:length]


def tag(record, day, terms, ids):
    title = text(record.get("title") or record.get("body"), 240)
    if not title:
        return None
    summary = text(record.get("body") or title, 600)
    evidence = (title + " " + text(record.get("body"), 4000)).casefold()
    keywords = [word for word in (*HIGH, *MEDIUM) if word.casefold() in evidence]
    level = "high" if any(word in HIGH for word in keywords) else "medium" if keywords else "info"
    sentiment = "neutral"
    for name, words in (("strong_negative", NEGATIVE), ("negative", DOWN), ("positive", UP)):
        if any(word.casefold() in evidence for word in words):
            sentiment = name
            break
    matches = {asset for pattern, asset in terms if pattern.search(evidence)}
    source_type = record["source_type"]
    source_key = str(record["source_record_key"])
    identity = json.dumps([source_type, source_key, record["content_date"], title], ensure_ascii=False)
    content_id = record.get("content_id") or ids.get((source_type, source_key))
    return {
        "event_id": hashlib.sha256(identity.encode()).hexdigest(),
        "trade_date": day.isoformat(), "published_at": record.get("published_at") or record["content_date"],
        "source": text((record.get("publisher") or {}).get("name") or source_type, 120),
        "source_type": source_type, "source_record_key": source_key,
        "title": title, "summary": summary, "content_id": str(content_id) if content_id else None,
        "sentiment": sentiment, "alert_level": level, "matched_keywords": keywords,
        "asset_ids": sorted({str(asset_id) for _, asset_id in matches if asset_id}),
        "wind_codes": sorted({code for code, _ in matches}), "replay": True,
    }


def priority(event):
    return ({"high": 0, "medium": 1, "info": 2}[event["alert_level"]],
            not event["wind_codes"], event["event_id"])


def export_news(source, output, days, catalog, codes, content_ids=None):
    dates = sorted(days)
    terms = asset_terms(catalog, codes)
    ids = {}
    if content_ids:
        with content_ids.open(encoding="utf8", newline="") as stream:
            ids = {(row["source_type"], row["source_record_key"]): row["content_id"]
                   for row in csv.DictReader(stream)}
    selected = defaultdict(dict)
    with source.open(encoding="utf8") as stream:
        for line in stream:
            record = json.loads(line)
            if record.get("source_type") not in {"news", "x_post"} or not record.get("source_record_key"):
                continue
            if not record.get("content_date"):
                continue
            original = date.fromisoformat(record["content_date"])
            index = bisect.bisect_left(dates, original)
            if not dates or original < dates[0] or index == len(dates):
                continue
            day = dates[index]
            event = tag(record, day, terms, ids)
            if event is None:
                continue
            events = selected[day]
            events[event["event_id"]] = event
            if len(events) > LIMIT:
                del events[max(events, key=lambda key: priority(events[key]))]
    count = alerts = 0
    with output.open("w", encoding="utf8", newline="\n") as stream:
        for day, events in sorted(selected.items()):
            for event in sorted(events.values(), key=lambda event: (event["published_at"], event["event_id"])):
                stream.write(json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n")
                count += 1
                alerts += event["alert_level"] != "info"
    return count, alerts
