# 交付数据导入

[行情导入 Compose](../compose.market-import.yml) 接收 `market_daily.py` 生成的批次目录和对应 CSV 原件。它将原件和批次产物归档到 SeaweedFS，将日频明细写入 ClickHouse，并在 MySQL 登记来源、按表对账结果和就绪时间。

在仓库根目录暂存首批行情。最后一行会打印批次目录。 [历史批量导入契约](../../docs/06-历史批量导入契约.md#本地暂存与对账)

```sh
uv run --no-project data-pipelines/ingest/market_daily.py \
  --source-dir 'data/目标资产价格变量' \
  --output-dir data/staged-market
```

在 `deploy/.env.market-import` 填入 `GUOYUAN_MARKET_BATCH`（批次目录的绝对路径）以及四项本地密码 `GUOYUAN_S3_SECRET`、`GUOYUAN_MYSQL_PASSWORD`、`GUOYUAN_MYSQL_ROOT_PASSWORD`、`GUOYUAN_CLICKHOUSE_PASSWORD`。原件目录默认使用 `data/目标资产价格变量`，可用 `GUOYUAN_MARKET_SOURCE` 指定绝对路径。

```sh
docker compose --env-file deploy/.env.market-import -f deploy/compose.market-import.yml up --build -d
docker compose --env-file deploy/.env.market-import -f deploy/compose.market-import.yml wait import-market
docker compose --env-file deploy/.env.market-import -f deploy/compose.market-import.yml logs import-market
```

日志以 `Batch … ready` 结束时，可以按 MySQL `ingest_batch.ready_at` 筛出就绪批次。`market_source` 记录原文件名、资产字典和读入、接受、合并、拒收计数。`ingest_result` 记录落表行数。ClickHouse 按批次和来源核对逻辑行数，查询明细时用 `FINAL` 去重。重复执行 `up` 会重新校验同一批次。
