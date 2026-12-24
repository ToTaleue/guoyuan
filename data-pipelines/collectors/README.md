# 实时采集

接入实时行情和资讯，规范化事件后写入 Kafka。按用途将事件送往 Flink 计算或展示增量链路。首版按照 [实时采集事件契约](../../docs/12-实时采集事件契约.md) 联调，先以本地 JSONL 验证回放、规范化及确认。

## 本地回放 Collector

回放器通过两路 WebSocket 发送统一事件。Collector 在本地 JSONL 完整写入并 flush 后确认原消息，输出可直接作为后续 Kafka 发布器的输入。

```sh
rtk proxy uv run --script data-pipelines/collectors/replay_collector.py \
  --server http://127.0.0.1:18086 \
  --output cleaned-data/replay-events/events.jsonl
```

输出的每行包含 `topic`、`key` 和符合[实时采集事件契约](../../docs/12-实时采集事件契约.md)的 `value`。回放器会在写入失败或连接中断时保留未确认的序号，重连后重复发送同一事件。

## Tree News

实时资讯采用本地规则解析，复用资讯归档、入库和索引逻辑。当前联调以追加写入的 JSONL 文件连接接收与解析进程。Java `data-service` 沿用已有资讯查询接口，正式实时推送随共享消息链路接入。

| 原始字段 | 处理方式 |
| --- | --- |
| `_id` | `source_record_key=tree:<id>`，按现有资讯业务键去重，重复消息保留首条已成功入库的版本 |
| `time` | 按 Unix 毫秒解析为 UTC `published_at`，取 UTC 日历日期作为 `content_date`；缺失或单位不符的消息拒收 |
| `received_at` | 接收端记录的带时区时间，转为 UTC 后保留在原件及资讯详情来源中 |
| `title`、`body` | 原文去除首尾空白，生成原文摘录，至少有一项非空 |
| `source` | 发布方，缺失时使用接收端识别的来源或 Tree News |
| `link`、`url`、`image` | 保留有效网页链接及待处理配图，不主动请求外链 |
| 其他字段（含可能的 `suggestions`） | 完整保存在 SeaweedFS 原始记录中 |

资产关联基于 MySQL 资产字典及明确别名（例如 `BTC`、`Bitcoin` 对应现有 BTCUSDT 现货参考序列），保留原文证据。方向记为 `unknown`，摘要标记 `source_excerpt`。全部处理在本地完成，模型调用次数为零。当前字段映射基于既有接收脚本及候选字段，仍需首批真实新闻确认 Tree 的消息和时间格式。

### 本地联调

已有捕获文件可先进行离线解析。命令从仓库根目录执行。

```sh
rtk proxy uv run --no-project --python 3.11 --with boto3==1.42.80 --with 'PyMySQL[rsa]==1.1.2' --with pyarrow==26.0.1 -- \
  python data-pipelines/collectors/tree_news.py test/tree_news_ws.jsonl --dry-run
```

启用现有 MySQL、SeaweedFS 和 Elasticsearch 后，去掉 `--dry-run` 并为 `uv run` 加上 `--env-file .env` 即可导入。`--follow` 模式等待捕获文件追加的完整行。导入失败后重新运行同一捕获文件，已提交的业务键会跳过，待索引记录继续同步。联调期间保留捕获文件，避免在跟随过程中替换或截断。

需要实时数据时，在另一个终端运行既有接收脚本（需要 `.env` 中配置 `TREE_API_KEY`，会建立外部 WebSocket 连接）。

```sh
rtk proxy uv run --script test/tree_news_ws.py --reconnect
```

### 运行日志与留存

默认日志目录为 `cleaned-data/logs/tree-news/`，使用 UTC 毫秒时间，终端与日志文件同步输出。接收和入库分别记录 `receiver.log`、`importer.log`。每个文件达到 10 MiB 时轮转，额外保留最近 5 个历史文件。可用 `--log-file` 指定其他路径，多实例联调时使用独立文件。

- 接收日志记录连接尝试、登录消息发送、消息类型和字节数、新闻 ID 与接收时间、心跳、断开、重连、错误及累计统计。
- 入库日志记录解析拒收原因与捕获文件偏移、重复跳过、入库成功、资产关联数量、索引结果、批处理耗时及累计统计。跟随模式每 60 秒记录进度，即使暂时没有新消息。
- 运行日志只记录诊断字段。新闻原文继续留存在 JSONL 和已导入的 SeaweedFS 原件中。捕获文件仍需保留用于重跑。
