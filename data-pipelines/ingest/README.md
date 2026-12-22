# 历史数据接入

归档和入库方案见 [历史批量导入契约](../../docs/06-历史批量导入契约.md)。

## 脚本

| 文件 | 用途 |
| --- | --- |
| [dim_asset.py](dim_asset.py) | 将原始 `代码对照.csv` 清洗为资产字典 `dim_asset.csv`，供 MySQL `dim_asset` 导入。 |
| [market_quality.py](market_quality.py) | 核查行情 CSV，应用日经 225 排除清单，输出清洗副本和质量清单。 |

## 资产字典清洗

从仓库根目录运行。

```sh
rtk proxy python3 data-pipelines/ingest/dim_asset.py \
  --source 'data/目标资产价格变量/代码对照.csv' \
  --output cleaned-data/dim_asset.csv
```

移除状态列，报告剔除的缺失资产。清理首尾空白，统一 Wind 代码和观测字段大小写，校验必填项、代码唯一性、日期范围和条数。

| 源交易日历 | 清洗结果 |
| --- | --- |
| 上交所交易日、深交所交易日、中证指数交易日 | `SSE`、`SZSE`、`CSI` |
| `TradingCalendar=…;Fill=Blank` | 取源日历代码，如 `HKEX`、`NYSE`、`TSE` |
| 中债公布日、该序列实际公布日 | `CHINABOND_PUBLICATION`、`SERIES_PUBLICATION` |
| `Days=Alldays;Fill=Blank` | `ALL_DAYS` |

新增源日历取值时更新映射。

`unit` 按 Wind 代码和观测类型映射。收益率保留百分数口径，例如 `1.7473` 表示 `1.7473%`。外汇单位记录每一单位基准货币对应的报价币种，BTC 采用 `usdt_per_btc`。商品按源报价尺度记录，COMEX 铜的 CSV 数值以美元/磅表示。 [美联储 H.10](https://www.federalreserve.gov/releases/h10/current/) · [CME 铜合约规格](https://www.cmegroup.com/markets/metals/base/copper.contractSpecs.html) · [币安 BTC/USDT](https://www.binance.com/en/trade/BTC_USDT)

## 行情质量核查

逐文件核查结果、排除清单、参考数据及重跑命令见 [目标资产日行情清洗](../cleaning/目标资产价格变量/README.md)。

## 资讯提取与入库试批

先按批次使用 V3.1 生成 SQLite 提取结果，然后由 `import_content.py` 校验输入任务键和证据，上传原件及版本化详情，事务写入 MySQL，并同步 Elasticsearch。当前本地版复用 Compose 的 `openmetadata-search` 容器和 `guoyuan-ods` 桶，使用独立业务索引 `guoyuan-content-v1` 与 `guoyuan-content` 别名。新来源原件在 `data/` 下按归档身份定位。已知缺失正文及失败记录保留在本地处理状态，后续需要单独的基础索引导入。

以下为已准备的下一批 5,000 条新闻的运行命令。

```sh
rtk proxy uv run --no-project --python 3.11 --env-file .env -- \
  python data-pipelines/cleaning/资讯数据/extract_content.py \
  cleaned-data/content/trial-v31-20261222/next-5000-input.jsonl \
  --state cleaned-data/content/trial-v31-20261222/next-5000.sqlite --limit 5000 --workers 8
rtk proxy uv run --no-project --python 3.11 --with boto3==1.42.80 --with 'PyMySQL[rsa]==1.1.2' --env-file .env -- \
  python data-pipelines/ingest/import_content.py \
  cleaned-data/content/trial-v31-20261222/next-5000-input.jsonl \
  --state cleaned-data/content/trial-v31-20261222/next-5000.sqlite
```

对同一批次重跑复用已成功模型结果和已归档对象，业务主键保持稳定。索引失败保留待同步记录，下一次运行继续同步。按 `content_extraction_run.status` 及 `review_reasons` 查待复核记录。
