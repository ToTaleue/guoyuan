"""Build the private dashboard snapshot from the local warehouse package."""

import csv
import hashlib
import json
import os
import re
from datetime import date, timedelta
from pathlib import Path

import pyarrow.compute as pc
import pyarrow.parquet as pq


FRONTEND = Path(__file__).resolve().parents[1]
WAREHOUSE = Path(os.getenv("GUOYUAN_PACKAGE_DIR") or FRONTEND.parent / "cleaned-data/warehouse").resolve()
OUTPUT = FRONTEND / "public/data/market.json"
COUNTRIES = {142: "中国", 502: "美国"}

# A shortlist of headline releases, not an inferred market-impact score.
HEADLINES = re.compile(
    r"联邦基金利率目标上限|官方制造业PMI|实际GDP年化季率|核心PCE物价指数年率|芝加哥PMI"
    r"|月(?:核心)?(?:CPI|PPI)年率|贷款市场报价利率LPR|M2货币供应年率|社会融资规模"
    r"|季度GDP年率|城镇调查失业率|社会消费品零售总额年率\(|工业增加值年率-单月"
    r"|工业企业利润年率-单月|外汇储备|贸易帐[(-]|出口年率-美元|进口年率-美元"
    r"|非农就业人口变动|月失业率|ADP就业人数变动|JOLTs职位空缺|月零售销售月率"
    r"|密歇根大学消费者信心指数|谘商会消费者信心指数|ISM(?:非)?制造业PMI$"
    r"|月耐用品订单月率|月工厂订单月率|FHFA房价指数月率|成屋销售年化总数"
    r"|纽约联储制造业指数|达拉斯联储制造业活动指数|美联储资产负债表"
    r"|Swift人民币在全球支付中占比|EIA原油库存变动|MBA30年期固定抵押贷款利率"
)


def verified_file(entry):
    path = (WAREHOUSE / entry["path"]).resolve()
    if not path.is_relative_to(WAREHOUSE) or hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
        raise ValueError(f"Invalid warehouse artifact: {entry['path']}")
    return path


def read_dataset(dataset, code, columns):
    with verified_file(dataset["dictionary"]).open(encoding="utf-8-sig", newline="") as source:
        dictionary = {row[code]: row for row in csv.DictReader(source)}
    table = pq.ParquetFile(verified_file(dataset["facts"])).read(columns=columns)
    if len(dictionary) != dataset["dictionary"]["rows"] or table.num_rows != dataset["facts"]["rows"]:
        raise ValueError(f"Unexpected row count for {dataset['dataset']}")
    return dictionary, table


def market(dataset):
    dictionary, table = read_dataset(
        dataset, "wind_code", ["wind_code", "trade_date", "value", "source_file_id", "source_line"]
    )
    files = {entry["sha256"]: Path(entry["source_name"]).name for entry in dataset["sources"]}
    end = pc.max(table["trade_date"]).as_py()
    start = date(end.year - 2, end.month, 1) + timedelta(days=end.day - 1)
    rows = table.filter(pc.greater_equal(table["trade_date"], start))
    assets = {
        code: {
            "code": code,
            "name": row["name"],
            "category": row["asset_class"],
            "measure": row["measure"],
            "unit": row["unit"],
            "calendar": row["calendar"],
            "series": [],
            "lines": [],
        }
        for code, row in dictionary.items()
    }
    for row in rows.sort_by("trade_date").to_pylist():
        asset = assets[row["wind_code"]]
        file = files[row["source_file_id"]]
        if asset.setdefault("file", file) != file:
            raise ValueError(f"Multiple source files for {row['wind_code']}")
        series = asset["series"]
        day = row["trade_date"].isoformat()
        if series and day == series[-1][0]:
            raise ValueError(f"Duplicate observation: {row['wind_code']} {day}")
        series.append((day, float(row["value"])))
        asset["lines"].append(row["source_line"])
    if any(not asset["series"] for asset in assets.values()):
        raise ValueError("Missing market observations in the selected period")
    return end, list(assets.values())


def indicators(dataset):
    dictionary, table = read_dataset(dataset, "indicator_code", ["indicator_code", "observation_date", "value"])
    table = table.drop_null().sort_by("observation_date")
    results = []
    for code, row in dictionary.items():
        series = table.filter(pc.equal(table["indicator_code"], code))
        recent = series.slice(max(0, len(series) - 60))
        results.append({
            "code": code,
            "name": row["name"],
            "unit": row["unit"],
            "series": [(r["observation_date"].isoformat(), float(r["value"])) for r in recent.to_pylist()],
        })
    return results


def catalog(dataset):
    return {
        "name": dataset["dataset"],
        "rows": dataset["facts"]["rows"],
        "dictionary": dataset["dictionary"]["rows"],
        "sources": len(dataset["sources"]),
        "rejected": dataset["counts"]["rejected"],
        "batch": dataset["batch_id"],
        "files": [
            {"name": Path(src["source_name"]).name, "bytes": src["bytes"], "hash": src["sha256"]}
            for src in dataset["sources"]
        ],
    }


def calendar(dataset, end):
    definitions, table = read_dataset(
        dataset, "series_code",
        ["release_id", "series_code", "region_code", "release_date", "release_clock", "raw_name",
         "former_value", "forecast_value", "actual_value"],
    )
    day = table["release_date"]
    window = pc.and_(pc.greater_equal(day, end - timedelta(days=31)), pc.less_equal(day, end + timedelta(days=8)))
    rows = table.filter(window).sort_by([("release_date", "ascending"), ("release_clock", "ascending")])
    events = []
    for row in rows.to_pylist():
        if row["region_code"] not in COUNTRIES or not HEADLINES.search(row["raw_name"]):
            continue
        clock = row["release_clock"]  # Source clock only. The package does not establish a time zone.
        suffix = re.search(r"\(([^()]+)\)$", row["raw_name"])
        unit = definitions.get(row["series_code"], {}).get("unit") or (suffix[1] if suffix else None)
        values = [row[k] for k in ("former_value", "forecast_value", "actual_value")]
        previous, forecast, actual = (float(v) if v is not None else None for v in values)
        events.append({
            "id": row["release_id"],
            "date": row["release_date"].isoformat(),
            "time": f"{clock // 3600:02d}:{clock // 60 % 60:02d}" if clock is not None else None,
            "country": COUNTRIES[row["region_code"]],
            "name": row["raw_name"][:suffix.start()] if suffix else row["raw_name"],
            "unit": unit,
            "previous": previous,
            "forecast": forecast,
            "actual": actual if row["release_date"] <= end else None,
        })
    return events


def main():
    manifest = json.loads((WAREHOUSE / "manifest.json").read_bytes())
    datasets = {item["dataset"]: item for item in manifest["datasets"]}
    end, assets = market(datasets["dwd_asset_daily"])
    events = calendar(datasets["dwd_calendar_release"], end)
    snapshot = {
        "asOf": end.isoformat(),
        "packageId": manifest["package_id"],
        "assets": assets,
        "events": events,
        "datasets": [catalog(d) for d in datasets.values()],
        "indicators": indicators(datasets["dwd_indicator_value"]),
        "unmatched": datasets["dwd_calendar_release"]["counts"]["unmatched"],
    }
    data = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(data, encoding="utf-8")
    print(f"{end}: {len(assets)} assets, {len(events)} events, {len(snapshot['indicators'])} indicators -> {OUTPUT}")


if __name__ == "__main__":
    main()
