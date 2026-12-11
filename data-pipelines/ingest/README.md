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

逐文件核查结果、排除清单、参考数据及重跑命令见 [目标资产日行情清洗](../cleaning/目标资产价格变量/README.md)。
