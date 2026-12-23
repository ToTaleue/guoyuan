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

先按批次使用 V3.1 生成 SQLite 提取结果，然后由 `import_content.py` 校验输入任务键和证据，上传原件及版本化详情，事务写入 MySQL，并同步 Elasticsearch。当前本地版复用 Compose 的 `openmetadata-search` 容器和 `guoyuan-ods` 桶，使用独立业务索引 `guoyuan-content-v1` 与 `guoyuan-content` 别名。新来源原件在 `data/` 下按归档身份定位。

首版直接导入已规范化的 JSONL 样本。已有记录会跳过，空摘要保持为空，正文和引用帖可全文检索，仅有链接的条目可按标题检索。该路径只访问本地 MySQL、SeaweedFS 和 Elasticsearch。长文件名的对象键超过 255 字节时使用源文件 SHA-256 和扩展名，原始文件名继续登记在 `source_file` 以及文章详情中。

```sh
rtk proxy uv run --no-project --python 3.11 --with boto3==1.42.80 --with 'PyMySQL[rsa]==1.1.2' --env-file .env -- \
  python data-pipelines/ingest/import_content.py \
  cleaned-data/content/first-release-20261223/input.jsonl --base-only
```

上述路径是本地首版追加批次（6,970 条）的输入文件。2026-12-23 验收通过后，累计 12,120 条已在 MySQL 和 Elasticsearch 对账，待同步记录为 0。 [首版范围](../../docs/08-资讯入库与LLM提取设计.md#2026-12-23-首版接入完成部分数据)

新闻默认本地摘录及资产关联。以下为已完成本地提取的 5,000 条新闻试批，不产生模型费用。`route_news.py` 额外输出高价值长文候选，候选文件仅在明确需要 AI 增强处理时使用 `extract_content.py --allow-paid-news`。

```sh
rtk proxy uv run --no-project --python 3.11 -- \
  python data-pipelines/cleaning/资讯数据/route_news.py \
  cleaned-data/content/trial-v31-20261222/next-5000-input.jsonl \
  --state cleaned-data/content/trial-v31-20261222/local-5000.sqlite \
  --candidates cleaned-data/content/trial-v31-20261222/local-5000-candidates.jsonl
rtk proxy uv run --no-project --python 3.11 --with boto3==1.42.80 --with 'PyMySQL[rsa]==1.1.2' --env-file .env -- \
  python data-pipelines/ingest/import_content.py \
  cleaned-data/content/trial-v31-20261222/next-5000-input.jsonl \
  --state cleaned-data/content/trial-v31-20261222/local-5000.sqlite
```

对同一批次重跑复用已成功模型结果和已归档对象，业务主键保持稳定。索引失败保留待同步记录，下一次运行继续同步。按 `content_extraction_run.status` 及 `review_reasons` 查待复核记录。

### 回填资讯列表摘录

新导入资讯会保存列表摘录。已有记录可从版本化详情补齐，回填可重复运行。摘要和详情版本沿用已发布数据。

```sh
rtk proxy uv run --no-project --python 3.11 --with boto3==1.42.80 --with 'PyMySQL[rsa]==1.1.2' --env-file .env -- \
  python data-pipelines/ingest/backfill_content_excerpts.py
```
