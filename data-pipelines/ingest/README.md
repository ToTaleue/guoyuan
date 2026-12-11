# 历史数据接入

读取赛题原件，清洗并标准化历史数据。原件归档到 ODS，结构化明细写成 DWD Parquet，并生成批次清单和拒收记录。

首批日频行情可用 [`market_daily.py`](market_daily.py) 本地暂存，运行命令和输出见[历史批量导入契约](../../docs/06-历史批量导入契约.md#本地暂存与对账)。

## 资产字典清洗

从仓库根目录运行，生成待导入 MySQL `dim_asset` 的 CSV。

```sh
rtk proxy python3 data-pipelines/ingest/dim_asset.py \
  --source 'data/目标资产价格变量/代码对照.csv' \
  --output data/cleaned/dim_asset.csv
```

脚本移除状态列并报告跳过的缺失资产。其余记录清理首尾空白，统一 Wind 代码和观测字段大小写，校验必填项、Wind 代码唯一性、日期范围和条数。空备注在 CSV 中留空。

| 源交易日历 | 清洗结果 |
| --- | --- |
| 上交所交易日、深交所交易日、中证指数交易日 | `SSE`、`SZSE`、`CSI` |
| `TradingCalendar=…;Fill=Blank` | 取源日历代码，如 `HKEX`、`NYSE`、`TSE` |
| 中债公布日、该序列实际公布日 | `CHINABOND_PUBLICATION`、`SERIES_PUBLICATION` |
| `Days=Alldays;Fill=Blank` | `ALL_DAYS` |

`calendar` 记录源文件使用的日历口径。新增日历取值需更新映射，行情日期按源文件验收。

`unit` 按 Wind 代码和观测类型映射。收益率保留百分数口径，例如 `1.7473` 表示 `1.7473%`。外汇单位记录每一单位基准货币对应的报价币种，BTC 采用 `usdt_per_btc`。商品按源报价尺度记录，COMEX 铜的 CSV 数值以美元/磅表示。 [美联储 H.10](https://www.federalreserve.gov/releases/h10/current/) · [CME 铜合约规格](https://www.cmegroup.com/markets/metals/base/copper.contractSpecs.html) · [币安 BTC/USDT](https://www.binance.com/en/trade/BTC_USDT)

## 行情质量核查

```sh
rtk proxy python3 data-pipelines/ingest/market_quality.py \
  --source-dir 'data/目标资产价格变量' \
  --output-dir data/cleaned/market
```

输出日经 225 清洗副本和 `market_quality.csv`。清单记录处置结果、日期、原值及原件行号。可通过 `--nikkei-reference` 传入 FRED 的 `NIKKEI225` CSV，对同日收盘值做比对。`dim_asset` 的日期和条数用于原件对账，清洗后的行情行数从清洗副本统计。

- 日经 225 的 49 条节假日沿用前值记录同时匹配 [`nikkei_closed_days.csv`](nikkei_closed_days.csv) 中的日期和原值时剔除。日本市场在 1989 年 2 月前曾有周六交易，其余历史周六保留并标记价格待核对。 [日本内阁府节假日档案](https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html) · [JPX 历史](https://www.jpx.co.jp/corporate/about-jpx/history/01-01.html) · [日经提供的 FRED 序列](https://fred.stlouisfed.org/series/NIKKEI225)
- 日本 10 年期国债的 70 条周末记录和日本财务省历史数据一致。中债公开历史覆盖的 139 个周末日期与中国 10 年期国债数据一致，四个中国国债期限的周末日期相同。较早的 25 个周末日期和豆粕的 3 条周末行情保留待核对。 [日本财务省](https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/index.htm) · [中债国债收益率曲线](https://yield.chinabond.com.cn/cbweb-pbc-web/pbc/showHistory)
- 欧元于 1999 年 1 月 1 日启用。源 EURUSD 的 6,068 条更早记录保留并标记，历史汇率的构造口径待 Wind 确认。 [欧洲央行](https://www.ecb.europa.eu/euro/intro/html/index.en.html)
