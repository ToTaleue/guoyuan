# 部署

根目录 `docker-compose.yml` 在同一个项目恢复历史数据、资讯和预计算特征，并启动统一工作台。`lineage` profile 在同一个项目启用 OpenMetadata。默认包目录和启动命令见 [一键启动](../README.md#一键启动)。历史数据和特征包目录可分别用 `GUOYUAN_PACKAGE_DIR` 和 `GUOYUAN_FEATURE_PACKAGE_DIR` 指定。

[任务二流式联调](../docs/09-任务二流式联调.md)使用独立的 `docker-compose.stream.yml`，通过同一份只读交付包衔接仓库。两套服务各有数据库、凭据和存储卷。请勿在共用的 `.env` 中指定 `COMPOSE_PROJECT_NAME`，可用 `STREAM_PROJECT_NAME` 单独指定回放项目名。

## 更新工作台的经济日历

已有工作台继续使用原历史包启动。日历修正包单独导入到同一个 Compose 项目。导入会核对行情和指标的批次清单、日历原件与行数，以及已发布的日历字典定义。新日历通过入库核对后，查询服务按就绪时间读取新批次。已有数据目录和特征包继续沿用启动时的配置。

```sh
rtk proxy uv run --no-project --python 3.13 --with pyarrow==26.0.1 \
  python data-pipelines/ingest/package_history.py --output-dir cleaned-data/warehouse-calendar-cleaned
rtk proxy env GUOYUAN_PACKAGE_DIR=./cleaned-data/warehouse-calendar-cleaned \
  docker compose run --rm --no-deps --build import-history --calendar-update
```

工作台使用自定义项目名时，在 `docker compose` 后加 `-p` 和该项目名。导入结束后刷新「数据目录」，查看经济日历的批次标识和质量检查结果。重复执行同一更新会复核已就绪的批次。

## 实时回放与预警

先按根目录 README 启动工作台。本机通过 HTTP 打开工作台时，在 `.env` 设置 `GUOYUAN_SECURE_COOKIE=false`。通过 HTTPS 部署时使用默认值。回放连接到工作台的 `features` 网络，工作台用了自定义 Compose 工程名时，把该名称传给 `GUOYUAN_WORKBENCH_PROJECT`。

下面的命令从赛题历史包准备日行情输入，复用特征交付包的冻结模型与预警规则，并以每个业务日间隔 250 毫秒回放。首次准备时指定一个新输出目录，后续可复用。

```sh
uv run --python 3.13 --script data-pipelines/replay/prepare.py \
  --warehouse cleaned-data/warehouse --models cleaned-data/feature-package/models.json \
  --output data/workbench-alert-replay

REPLAY_MODE=file REPLAY_DIR=./data/workbench-alert-replay \
  RULE_DIR=./cleaned-data/feature-package/rule FROM_DAY=2025-10-01 UNTIL_DAY=2026-04-30 \
  docker compose -p guoyuan-workbench-real-replay -f docker-compose.stream.yml \
    -f deploy/workbench-replay.yml --profile replay up --build -d --wait
```

管理员登录后打开「实时回放」，等推送连接后点击「开始回放」。展开预警可查看触发值、阈值和规则版本。重连后页面补读最近 30 条已发送预警，并按事件 ID 合并。所有已登录账号可查看本次回放。

需要模拟输入时，先用当前回放的 Compose 工程名和配置文件执行 `down`，再使用以下命令。每个回放工程执行一次完整回放，中断后可从 Kafka 已发送位置继续。需要从头播放时，用 `down` 关闭当前回放工程，再使用新的项目名启动。同一工作台一次连接一个回放工程。

```sh
REPLAY_MODE=demo docker compose -p guoyuan-workbench-demo-replay \
  -f docker-compose.stream.yml -f deploy/workbench-replay.yml --profile replay up --build -d --wait
```

浏览器验收使用待开始的回放工程。以下命令验证真实行情模式收到 WebSocket 预警和重连补读。验收模拟模式时，将 `REPLAY_MODE` 改为 `demo`。

```sh
WORKBENCH_REPLAY_URL=http://127.0.0.1:18000 REPLAY_MODE=file \
  node --env-file=.env stream-frontend/node_modules/@playwright/test/cli.js \
  test -c stream-frontend/playwright.config.ts workbench-replay.spec.ts
```

### 工作台回放性能复测

工作台回放默认每 250 ms 尝试将 Flink 日线的短批次写入 ClickHouse，每次快照查询结束后间隔 250 ms 再查。用 `REPLAY_DAILY_FLUSH_MS=0` 可在吞吐测试中只按满批次和检查点落库。用 `GUOYUAN_REPLAY_SNAPSHOT_DELAY_MS=2000` 可恢复之前的快照查询间隔。

先启动工作台并生成真实回放输入。用新项目名启动待开始的回放，每次测试只连接一个回放工程。以下示例以 250 ms 间隔回放 1,219 条日行情。

```sh
REPLAY_MODE=file REPLAY_DIR=./data/workbench-alert-replay \
  RULE_DIR=./cleaned-data/feature-package/rule FROM_DAY=2025-10-01 UNTIL_DAY=2025-11-14 \
  PROFILE_FEATURES=true \
  docker compose -p guoyuan-replay-perf -f docker-compose.stream.yml \
    -f deploy/workbench-replay.yml --profile replay up --build -d --wait

WORKBENCH_PERF_URL=http://127.0.0.1:18000 WORKBENCH_PERF_PROJECT=guoyuan-replay-perf \
  WORKBENCH_PERF_ROWS=1219 \
  node --env-file=.env stream-frontend/node_modules/@playwright/test/cli.js \
  test -c stream-frontend/playwright.config.ts workbench-performance.spec.ts --workers=1 --retries=0
```

脚本用 Chromium 测量主页、行情和回放页的内容可见时间，每页使用五个新浏览器上下文。回放测试从网页发起，核对最终日线行数及所有标的的末条日线，并统计 Kafka 到写入、写入到浏览器快照和点击到首行可见的耗时。快照只含各标的最新日线，浏览器延迟按收到的日线抽样。报告记录宿主机和容器的时差估计及测量误差。

本机 Docker 和 Chromium 的实测如下。每个回放配置跑一次，均从空的回放工程开始。回放吞吐包含实际发送节奏和排队等待。

| 回放负载与配置 | 日线吞吐 | 点击到首行可见 | Kafka 到写入 p95 | 写入到浏览器快照 p95 | 同屏采到的日线 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1,219 条，按日间隔 250 ms，原配置 | 88 条/秒 | 7.86 s | 4.82 s | 2.08 s | 117 |
| 同上，写入与查询均设为 250 ms | 107 条/秒 | 2.87 s | 314 ms | 314 ms | 1,104 |
| 314,269 条，无发送间隔，原配置 | 16,615 条/秒 | 3.35 s | 10.65 s | 1.68 s | 244 |
| 同上，写入与查询均设为 250 ms | 15,593 条/秒 | 1.84 s | 13.85 s | 1.09 s | 1,214 |
| 同上，保留满批次写入，查询设为 250 ms | 14,962 条/秒 | 1.85 s | 10.50 s | 622 ms | 1,186 |

各轮浏览器快照样本数不同，跨环境时间戳的测量不确定度约为 46–58 ms。全量突发仍低于赛题吞吐目标。按工作台默认回放节奏测得主页摘要、行情图表和回放连接就绪的中位数分别为 90、198 和 177 ms。每页五次样本中的最慢值分别为 126、208 和 255 ms。这组数据覆盖本机访问和已启动的后端。

- [初始化](init/README.md) · 准备存储桶、Kafka topic 和数据库结构。
- [OpenMetadata](openmetadata/README.md) · 登记数据资产和历史血缘。

运行顺序和验收要求见[一键启动与验收](../docs/03-确定技术栈.md#一键启动与验收)。

## 结构化历史数据启动

首次准备数据时，将赛题的目标资产价格目录、两个指标工作簿和经济日历工作簿放入 `data/`，从仓库根目录运行打包命令。已有同版交付包时可直接启动。赛题原件和生成包留在本地数据目录。

```sh
uv run --no-project --python 3.13 --with pyarrow==26.0.1 python data-pipelines/ingest/package_history.py
docker compose -f docker-compose.warehouse.yml up --build -d --wait adminer
```

打包命令复用现有清洗流程，生成 `cleaned-data/warehouse/manifest.json`、三份 Parquet、三份字典 CSV、ODS 原件和质量材料。也可用 `GUOYUAN_PACKAGE_DIR` 挂载已生成的同结构包。以上命令仅启动历史数据仓库。Compose 等待三种存储就绪后执行 SQL 和导入，成功后启动 Adminer。全平台启动见[根目录说明](../README.md#一键启动)。

```sh
docker compose -f docker-compose.warehouse.yml exec mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u "$MYSQL_USER" "$MYSQL_DATABASE" -e "SHOW TABLES; SELECT dataset, status FROM ingest_batch ORDER BY dataset;"'
docker compose -f docker-compose.warehouse.yml exec clickhouse sh -c 'clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --database "$CLICKHOUSE_DB" --query "SHOW TABLES"'
docker compose -f docker-compose.warehouse.yml logs import-history
```

在 [Adminer](http://127.0.0.1:18090/) 选择 MySQL，服务器填 `mysql`，用户填 `guoyuan`，库名填 `guoyuan_data`，默认密码为 `guoyuan-local`。ClickHouse 页面可执行 `SHOW TABLES FROM guoyuan_data`。SeaweedFS 的 S3 端点是 `http://127.0.0.1:18333`，默认访问键为 `guoyuan`，密钥为 `guoyuan-local-secret`。所有发布端口绑定在本机地址，可用 `docker-compose.warehouse.yml` 里的 `GUOYUAN_*` 变量覆盖。

重跑同一个包会复核已完成批次，复用就绪记录。中断后以同一个包重跑，导入任务清理该批次已部分写入的 ClickHouse 数据并重新装载。当前入口装载一个初始快照。需要并排验证另一版数据包时，可使用不同的 Compose 项目名和端口创建一套新卷。

## 资讯数据交付

源环境准备好 `data/` 原件、历史数据包、`.env` 和已清洗的 `cleaned-data/content/content.jsonl` 后，从仓库根目录运行。基础入库保留已发布的 AI 短报和标的陈述，新增记录仅使用本地存储和搜索服务，模型调用费用为零。

```sh
docker compose -f docker-compose.warehouse.yml --profile content up -d --wait openmetadata-search
uv run --no-project --python 3.11 --with boto3==1.42.80 --with 'PyMySQL[rsa]==1.1.2' --env-file .env -- \
  python -u data-pipelines/ingest/import_content.py cleaned-data/content/content.jsonl \
  --base-only --expected-records 950335

docker compose -f docker-compose.warehouse.yml --profile content-delivery build import-content
docker compose -f docker-compose.warehouse.yml --profile content-delivery run --rm --no-deps import-content create release --expected-records 950335
```

导入日志每 30 秒输出一行 JSON 进度，并在发布、索引和完成时输出阶段记录。`publish_total` 包含正文归档与 MySQL 提交，`index_total` 包含正文读取、Elasticsearch 写入和刷新。内层阶段用于定位耗时。每 20,000 条新增资讯同步一次搜索。中断后重跑同一条导入命令，已写入的记录会跳过，待同步记录会继续处理。

交付目录 `cleaned-data/content-delivery/release/` 包含带校验值的清单、保留原 ID 的 MySQL 数据、SeaweedFS 对象分卷和 Elasticsearch 索引快照。交付工作台时将目录与另两个交付包一并放到目标机器，然后按根目录说明启动。如果只验收资讯恢复，可在空资讯库上执行下面的命令。已有相同交付包时可以重跑。不同版本使用新的部署卷隔离。

```sh
docker compose -f docker-compose.warehouse.yml --profile content-delivery up --build -d --wait import-content frontend adminer
docker compose -f docker-compose.warehouse.yml logs import-content
```

恢复端按分卷并行写入对象、批量装载 MySQL，并通过 Elasticsearch 快照恢复 `guoyuan-content` 别名和索引。恢复中断可续跑已经完成的对象分卷。每个阶段单独计时。验收比对来源条数、抽样资讯版本和归档对象，并检查与历史数据包的资产 ID 对应关系。交付目录根路径可用 `GUOYUAN_CONTENT_PACKAGE_ROOT` 设置，包名可用 `GUOYUAN_CONTENT_PACKAGE_NAME` 设置。

## 从空卷重建

从旧版 `guoyuan` 业务库升级时，当前 Compose 使用新的 MySQL、ClickHouse 和 OpenMetadata 搜索卷。重新启动服务即可用现有交付包装载 `guoyuan_data`，启用 `lineage` 后会重新登记血缘。旧卷保留，可用于回查旧数据。

已有旧路径交付包时，先把 `cleaned-data/warehouse/` 移到其他位置，再运行上面的打包命令。新包使用 `raw/<相对目录>/<文件主名>--<SHA-256>.<扩展名>` 归档原件。

确认新包就位后，在仓库根目录执行以下命令。`down --volumes` 会删除本仓库 MySQL、ClickHouse 和 SeaweedFS 的数据卷。

```sh
docker compose -f docker-compose.warehouse.yml down --volumes --remove-orphans
docker compose -f docker-compose.warehouse.yml up --build -d --wait adminer
```
