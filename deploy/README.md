# 部署

根目录 `docker-compose.yml` 在同一个项目恢复历史数据、资讯和预计算特征，并启动统一工作台。`lineage` profile 在同一个项目启用 OpenMetadata。默认包目录和启动命令见 [一键启动](../README.md#一键启动)。历史数据和特征包目录可分别用 `GUOYUAN_PACKAGE_DIR` 和 `GUOYUAN_FEATURE_PACKAGE_DIR` 指定。

[任务二流式联调](../docs/09-任务二流式联调.md)使用独立的 `docker-compose.stream.yml`，通过同一份只读交付包衔接仓库。两套服务各有数据库、凭据和存储卷。请勿在共用的 `.env` 中指定 `COMPOSE_PROJECT_NAME`，可用 `STREAM_PROJECT_NAME` 单独指定回放项目名。

系统平台的 JMeter 混合业务、阶梯、Sentinel 与 Redis 并发压测命令和本机实测结果见[系统平台并发压测报告](../docs/17-系统平台并发压测报告.md)。官方 HTML、JTL 和 Prometheus 时间序列生成在 `data/load-test-reports/`。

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
  --content cleaned-data/content/content.jsonl \
  --output data/workbench-alert-replay-news

REPLAY_MODE=file REPLAY_DIR=./data/workbench-alert-replay-news \
  RULE_DIR=./cleaned-data/feature-package/rule FROM_DAY=2025-10-01 UNTIL_DAY=2026-04-30 \
  docker compose -p guoyuan-workbench-real-replay -f docker-compose.stream.yml \
    -f deploy/workbench-replay.yml --profile replay up --build -d --wait
```

`--content` 为可选参数。资讯按交易日对齐，非交易日的记录顺延至下一个观测日，每日最多 8 条，使用离线关键词和资产匹配规则标记情绪与预警。可选 `--content-ids` 接收主库导出的 `source_type,source_record_key,content_id` CSV，未关联时保留来源记录键。资讯通过独立的 `news.received` topic 发布，页面实时展示并补读最近 50 条。模拟模式提供标记为「模拟」的资讯。

管理员登录后打开「实时回放」，等推送连接后点击「开始回放」。展开预警可查看触发值、阈值和规则版本。重连后页面补读最近 30 条已发送预警，并按事件 ID 合并。所有已登录账号可查看本次回放。

需要模拟输入时，先用当前回放的 Compose 工程名和配置文件执行 `down`，再使用以下命令。每个回放工程执行一次完整回放，中断后可从 Kafka 已发送位置继续。需要从头播放时，用 `down` 关闭当前回放工程，再使用新的项目名启动。同一工作台一次连接一个回放工程。

```sh
REPLAY_MODE=demo docker compose -p guoyuan-workbench-demo-replay \
  -f docker-compose.stream.yml -f deploy/workbench-replay.yml --profile replay up --build -d --wait
```

浏览器验收使用待开始的回放工程。以下命令验证真实行情模式收到 WebSocket 预警和重连补读。验收模拟模式时，将 `REPLAY_MODE` 改为 `demo`。

```sh
WORKBENCH_REPLAY_URL=http://127.0.0.1:18000 REPLAY_MODE=file REPLAY_NEWS_EXPECTED=true \
  node --env-file=.env stream-frontend/node_modules/@playwright/test/cli.js \
  test -c stream-frontend/playwright.config.ts workbench-replay.spec.ts
```

### 工作台回放性能复测

真实回放服务在就绪前校验完整行情和指标文件的 SHA-256、日期顺序和数据血缘，并保存所选日期范围内的已校验记录。首行计时从浏览器点击开始。更新输入文件或日期范围后重新创建回放服务。Kafka 尾部仍按原快照指纹校验，恢复时重发未封口的业务日。

工作台默认将 Flink 网络缓冲刷新间隔设为 10 ms，每 30 ms 尝试写入日线短批，满批阈值为 4,096 行。ClickHouse 确认写入后才允许检查点通过。新建日线卷按年分区，既有月分区卷可继续使用。

`deploy/workbench-replay.yml` 默认启用 `REPLAY_LIVE_QUOTES_ENABLED`。Flink 将最新行情、特征和状态写入 `guoyuan.replay.quotes.v1`，工作台用 `/ws/replay` 和 `/api/replay/latest` 同步内存中的最新业务版本。`/ws/market`、`/api/stream/latest`、`/api/stream/history` 和官方 Redis 快照读取已写入 ClickHouse 的数据。启用时，官方推送和查询无人使用的分片检查放慢到两秒。设为 `REPLAY_LIVE_QUOTES_ENABLED=false` 并重新创建回放工程的 JobManager、TaskManager 和 Dashboard，即可让工作台沿用 ClickHouse 投影。工作台、网关、回放服务一次使用同一版本。将开关设为 `false` 与 `true`，分别以空卷做对照。

用 `uv run --no-project --python 3.13 python test/recover_stream.py --enable-live-quotes-on-restore` 验证从关闭热路径时的 Savepoint 恢复后，可启用 Kafka 工作台路径并继续写入和回放。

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

全量突发测试使用新项目名，省略 `FROM_DAY` 和 `UNTIL_DAY`，设置 `DAY_PAUSE_MS=0 REPLAY_DAILY_FLUSH_MS=0 REPLAY_BUFFER_TIMEOUT_MS=100 GUOYUAN_REPLAY_SNAPSHOT_DELAY_MS=250`，并将 `WORKBENCH_PERF_ROWS` 改为 `314269`。

脚本用 Chromium 测量主页、行情和回放页的内容可见时间，每页使用五个新浏览器上下文。回放测试从网页发起，核对最终日线行数及所有标的的末条日线，记录 Kafka 到写入和到浏览器快照的耗时、快照相对写入的时间差，以及点击到首行可见的分段耗时。快照先到时，相对写入的时间差为负。快照只含各标的最新日线，报告以业务键和修订号匹配实际收到的日线，并给出样本覆盖率。所有 Docker 查询均异步运行，报告保留宿主与容器的时差估计和误差。

下表为上一轮 ClickHouse 路径的历史对照。本轮 Kafka 热路径与关闭开关的同机结果见 [Kafka 热路径复测](../docs/15-工作台回放性能实验记录.md#kafka-热路径复测)。日线吞吐从首条发送算到最后一批写入，包含实际发送节奏、排队和最终落库。生产者速率按日线记录的首末发送时间计算。跨主机和容器的快照延迟估计误差约为 40–90 ms。

| 回放负载 | 版本 | 日线吞吐（条/秒） | 点击到首行可见 | Kafka 到写入 p95 | 写入到浏览器 p95 | 快照样本 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1,219 条，按日间隔 250 ms | `54e987f` | 107 | 4.44 s | 332 ms | 346 ms | 1,052 |
| 同上 | 本轮 | 108 | 1.38 s | 247 ms | 168 ms | 1,190 |
| 314,269 条，无发送间隔 | `54e987f` | 7,261 | 3.43 s | 18.81 s | 4.06 s | 1,255 |
| 同上 | 本轮 | 8,832 | 6.06 s | 22.34 s | 1.93 s | 1,136 |

演示回放的 Kafka 到浏览器快照 p95 从 634 ms 降到 295 ms，特征计算 p95 为 139 µs。全量生产者从 28,295 提升到 66,037 条/秒，ClickHouse 日线从 676 个月分区降到 57 个年分区。本轮全量写入前的尾延迟和首行耗时均上升。生产者发送更集中，可能加重下游排队，具体原因待单项复测。全量首次沿用 10 ms 网络缓冲时遇到一次 27 秒的检查点，最终写齐 314,269 条，复测改用 100 ms。交接记录中的历史峰值约为 16,600 条/秒，本机本轮对照低于该结果，当前仍有明显运行波动。100 ms 端到端与推送目标、100,000 条/秒目标仍有差距。剖析、已试改动和待比较的方案见 [工作台回放性能实验记录](../docs/15-工作台回放性能实验记录.md)。

#### 并行度、批次和恢复复测

`REPLAY_COMPUTE_PARALLELISM` 默认是 1，仅控制日封口、滚动特征和日线写入。提高并行度时，给单个 TaskManager 设置至少同样数量的 `REPLAY_TASK_SLOTS`，例如 `REPLAY_COMPUTE_PARALLELISM=4 REPLAY_TASK_SLOTS=4`。保持 Kafka 单分区。用独立的项目和空卷逐项对比 `REPLAY_DAILY_DISABLE_CHAINING`、`REPLAY_DAILY_BATCH_ROWS`（4,096、8,192、16,384）、`REPLAY_DAILY_COMPACT` 和 `REPLAY_DAILY_IN_FLIGHT`（1、2、4）。仓库写入保持原来的 2,048 行批次，日线按显式列清单路由到物化视图。

全量突发复测使用 `REPLAY_COMPUTE_PARALLELISM=2 REPLAY_TASK_SLOTS=4 REPLAY_DAILY_BATCH_ROWS=8192 REPLAY_DAILY_COMPACT=true REPLAY_DAILY_IN_FLIGHT=4`，沿用上面的无间隔发送和 100 ms 网络缓冲。演示复测保留 4,096 行、一个在途请求和 30 ms 短批刷新。每个写入 subtask 最多持有 32,768 行及 32 MiB 已提交数据，单批最多 16 MiB。结果和时钟披露见 [吞吐优化复测](../docs/15-工作台回放性能实验记录.md#吞吐优化复测)。

给基线和候选的已构建镜像设置不同标签，再运行扩缩容演练。起始标签需要对应 `guoyuan-daily`、`guoyuan-dashboard` 和 `guoyuan-alerts`，候选标签需要对应 `guoyuan-daily`。脚本验证 1 → 4 → 1、并行度 4 下的 TaskManager 恢复、冷重放摘要和告警去重。

```sh
rtk proxy uv run --no-project --python 3.13 python test/recover_stream.py \
  --resize-from-image throughput-base --resize-image throughput-final \
  --enable-live-quotes-on-restore --output /tmp/guoyuan-resize.json
```

#### Flink 计算吞吐

以下命令使用已生成的真实回放输入与冻结模型。预先校验输入并写入内存文件系统。每个并行度跑一次预热和两次正式测量，均从空状态开始。测量包含 Flink 本地作业启动、真实输入解析、按日封口、滚动特征、模型推理、风险输入、CEP 信号、报价输出和末端摘要完全排空。原始输入包含指标和封口记录，日线输出按业务键和日期去重。指标和封口参与输入读取与水位线，日线计算分支消费行情。各并行度的输出按内容摘要核对。下列命令的末端为 Flink 内存计数与摘要，ClickHouse 和浏览器端到端结果由前面的工作台测试测量。

```sh
rtk proxy docker build -t guoyuan-daily:throughput-final flink-jobs
rtk proxy docker run --rm --tmpfs /tmp:exec,size=600m \
  -e REPLAY_LIVE_QUOTES_ENABLED=true \
  -v "$PWD/data/workbench-alert-replay:/replay:ro" \
  --entrypoint java guoyuan-daily:throughput-final \
  -Xmx3g -cp '/opt/flink/usrlib/*:/opt/flink/lib/*' \
  org.guoyuan.stream.ComputeBenchmark /replay/observations.ndjson 1 2
```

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

在 [Adminer](http://127.0.0.1:18090/) 选择 MySQL，服务器填 `mysql`，用户填 `guoyuan`，库名填 `guoyuan_data`，密码使用 `.env` 中的 `GUOYUAN_MYSQL_PASSWORD`。ClickHouse 页面可执行 `SHOW TABLES FROM guoyuan_data`。SeaweedFS 的 S3 端点是 `http://127.0.0.1:18333`，访问键默认 `guoyuan`，密钥使用 `GUOYUAN_S3_SECRET_KEY`。所有发布端口绑定在本机地址，可用 `docker-compose.warehouse.yml` 里的 `GUOYUAN_*` 变量覆盖。

## 本地凭据

首次使用 `python deploy/hub/create_env.py` 生成权限为 0600 的 `.env`。已有配置需保留当前数据卷对应的凭据，并在数据库、对象存储及应用端同步轮换弱口令。新增加的 `GUOYUAN_OPENMETADATA_DB_PASSWORD`、`GUOYUAN_SENTINEL_PASSWORD` 也必须设置，可用 `python -c 'import secrets; print(secrets.token_hex(24))'` 为每项分别生成值。生成脚本拒绝覆盖既有配置。请勿提交或共享 `.env`。

重跑同一个包会复核已完成批次，复用就绪记录。中断后以同一个包重跑，导入任务清理该批次已部分写入的 ClickHouse 数据并重新装载。当前入口装载一个初始快照。需要并排验证另一版数据包时，可使用不同的 Compose 项目名和端口创建一套新卷。

## 资讯数据交付

源环境准备好 `data/` 原件、已导入的历史数据包、`.env` 和已清洗的 `cleaned-data/content/content.jsonl` 后，从仓库根目录运行。基础入库保留已发布的 AI 短报和标的陈述，新增记录仅使用本地存储和搜索服务，模型调用费用为零。

先创建 `cleaned-data/content-delivery/` 或指定已有的 `GUOYUAN_CONTENT_PACKAGE_ROOT`，确认目标包名尚未使用。仅在打包的源工程叠加 `deploy/content-export.yml`，让打包容器和搜索服务能写入该目录。导入与工作台仍使用默认的只读挂载。以下命令假设源工程使用仓库文件的默认项目名。自定义工程应在执行前统一设置 `COMPOSE_PROJECT_NAME`。

```sh
docker compose -f docker-compose.warehouse.yml -f deploy/content-export.yml --profile content up -d --wait openmetadata-search
COMPOSE_FILE=docker-compose.warehouse.yml COMPOSE_PROFILES=content \
  uv run --no-project --python 3.11 --with boto3==1.42.80 --with 'PyMySQL[rsa]==1.1.2' --env-file .env -- \
  python -u data-pipelines/ingest/import_content.py cleaned-data/content/content.jsonl \
  --base-only --expected-records 950335

docker compose -f docker-compose.warehouse.yml -f deploy/content-export.yml --profile content-delivery run --rm --no-deps --build import-content create release --expected-records 950335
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
