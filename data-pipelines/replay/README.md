# WebSocket 离线回放

回放器读取录制的 BTC 行情和 Tree News 资讯，按照原录制接收时间播放。启动后等待 Collector 连接和开始指令。历史数据继续通过交付包导入数据库。

## 本地启动

```sh
rtk proxy uv run --python 3.11 --script data-pipelines/replay/server.py --check
rtk proxy uv run --python 3.11 --script data-pipelines/replay/server.py
```

默认监听 `127.0.0.1:18086`，读取 `cleaned-data/replay/`。可通过 `--recordings-dir`、`--host`、`--port` 或环境变量 `REPLAY_RECORDINGS_DIR`、`REPLAY_HOST`、`REPLAY_PORT` 修改。依赖已安装或缓存时，`uv run` 可增加 `--offline`。服务运行时仅访问本地录制文件和已连接的客户端。

```sh
rtk proxy curl -fsS http://127.0.0.1:18086/replay/status
```

录制目录为空时，服务进入 `idle`，场景列表为空。现有 `test/tree_news_ws.jsonl` 中的登录、心跳等诊断消息需要在制作录制包时过滤。

## 录制包格式

每个场景有独立目录，服务启动时读取并验证 `manifest.json` 和对应 JSONL 文件。每个录制文件只包含同一来源的业务消息。

```text
cleaned-data/replay/
  btc-demo/
    manifest.json
    market.jsonl
    news.jsonl
```

清单使用 `format_version: 1`。`assets` 记录标的，`asset_map` 将源标的映射为已导入 `dim_asset` 的十进制字符串 ID，`received_from` 和 `received_to` 对应全场景最早及最晚的 `received_at`。`files` 按顺序列出文件，记录来源、流类型、实际行数及文件 SHA-256。以下为格式示例，校验值需使用对应文件的实际值。

```json
{
  "format_version": 1,
  "scenario_id": "btc-demo",
  "assets": ["BTCUSDT"],
  "asset_map": {"BTCUSDT": "42"},
  "received_from": "2025-01-01T00:00:00Z",
  "received_to": "2025-01-01T00:00:01Z",
  "files": [
    {"stream": "market", "source": "binance", "file": "market.jsonl", "record_count": 1, "sha256": "<market.jsonl SHA-256>"},
    {"stream": "news", "source": "tree-news", "file": "news.jsonl", "record_count": 1, "sha256": "<news.jsonl SHA-256>"}
  ]
}
```

每行均为完整 JSON 对象，`kind` 为 `market` 或 `news`，`received_at` 为带时区的 ISO 8601 时间，`payload` 保留数据源原始消息。下面两行仅用于说明格式。

```jsonl
{"kind":"market","received_at":"2025-01-01T00:00:00Z","payload":{"e":"kline","s":"BTCUSDT","k":{"c":"100000","x":true}}}
{"kind":"news","received_at":"2025-01-01T00:00:01Z","payload":{"_id":"example","time":1735689601000,"title":"BTC example"}}
```

校验包括清单版本、文件路径、SHA-256、行数、消息类型和接收时间范围。原始消息统一按接收时间排序，同一时间戳按清单文件顺序和行号排序。

## 控制接口

HTTP 接口供本地联调和后续 data-service 转发使用，交付时在 Compose 内网提供。

| 方法 | 路径 | 请求体 |
| --- | --- | --- |
| GET | `/replay/status` | |
| POST | `/replay/start` | `{"scenario_id":"btc-demo","speed":10}` |
| POST | `/replay/pause` | |
| POST | `/replay/resume` | |
| POST | `/replay/stop` | |
| POST | `/replay/speed` | `{"speed":100}` |

所有成功操作返回当前状态，包含会话 ID、场景、倍速、发送与确认数量、回放时钟、连接状态、暂停原因及错误。倍速默认 1，允许 0.1 至 1000 倍。未知场景返回 404，参数非法返回 400，当前状态不允许操作时返回 409。

每种来源连接一个 Collector。所有场景所需连接建立后才能开始，同一时刻仅运行一个会话。状态为 `idle`、`running`、`paused`、`stopped`、`finished` 或 `failed`。新一轮回放生成新的 `replay_id`。

```sh
rtk proxy curl -fsS -X POST http://127.0.0.1:18086/replay/start \
  -H 'Content-Type: application/json' -d '{"scenario_id":"btc-demo","speed":10}'
```

## WebSocket 协议

- 行情 `ws://127.0.0.1:18086/ws/market`
- 资讯 `ws://127.0.0.1:18086/ws/news`

回放器发送 `type=record` 的消息。`sequence` 从 1 开始，在两路数据之间全局递增。`value` 是符合实时采集事件契约的规范化事件，`record` 原样保留录制行，`recording` 标识清单场景、原文件、校验值和原始行号。重发同一序号时 `value` 完全一致。

```json
{
  "type": "record",
  "replay_id": "session-id",
  "sequence": 1,
  "stream": "market",
  "source": "binance",
  "topic": "market.kline",
  "key": "session-id:42",
  "value": {"version": 1, "event_type": "market.kline", "event_id": "session-id:1", "payload": {"asset_id": "42"}},
  "recording": {"scenario_id": "btc-demo", "file": "market.jsonl", "sha256": "<SHA-256>", "line": 1},
  "record": {"kind": "market", "received_at": "2025-01-01T00:00:00Z", "payload": {"e": "kline", "s": "BTCUSDT", "k": {"c": "100000", "x": true}}}
}
```

Collector 完成 Kafka 发布后，通过同一个 WebSocket 确认。

```json
{"type":"ack","replay_id":"session-id","sequence":1}
```

- 每次最多等待一条记录确认。回放时钟依据原接收时间与倍速推进，确认较慢时延后发送后续记录。
- `sent_records` 为已发送的不同记录数，`confirmed_records` 为连续确认数量，全部确认后状态为 `finished`。
- 暂停冻结回放时钟，已发出的记录仍可确认。继续或改变倍速时保留当前位置。停止结束会话，忽略该会话的后续确认。
- 所需 Collector 断开时自动暂停，全部重新连接后自动继续。未确认记录会重新发送，`replay_id` 和 `sequence` 保持一致。手动暂停需主动继续。确认超时（默认 30 秒，可通过 `--ack-timeout` 修改）关闭对应连接，等待重连。
- Collector 应在 Kafka 就绪后建立连接，并以 `replay_id` 和 `sequence` 作为稳定的消息标识。回放服务进程重启后重新进入等待状态。

## 测试

```sh
rtk proxy uv run --no-project --python 3.11 --with aiohttp==3.13.3 \
  python -m unittest discover -s test -p test_replay.py -v
```

测试构造独立的合成录制包，使用真实本地 HTTP 和两路 WebSocket 连接验证清单校验、等待开始、全局顺序、暂停、倍速、继续、停止、重复回放、断线和确认超时恢复。

## 历史行情回放输入

[prepare.py](prepare.py) 从任务一交付包读取行情，复用已核验的批次号、Wind 代码、指标口径、业务日期和原件行号。输出按日期、代码排序的原始观测，供 Kafka 发布器回放。此步骤不依赖在线服务。

## 使用历史交付包

在仓库根目录执行。第一条命令生成[日频特征与冻结模型](../modeling/README.md)，已有同批次模型时可跳过。两个输出目录均须是新目录。

```sh
uv run --python 3.13 --no-project data-pipelines/modeling/build.py --warehouse cleaned-data/warehouse --output data/task2-full
uv run --python 3.13 --no-project data-pipelines/replay/prepare.py --warehouse cleaned-data/warehouse --models data/task2-full/models.json --output data/task2-feed
```

- `observations.ndjson` 每行一条资产原始观测，保留业务日期、单位、来源、资产行情批次及可核实的可用时间。`indicators.ndjson` 保存独立的市场指标观测，当前包含 `commodity_futures_turnover`。成交额没有资产代码，保留自身的观测日期、指标批次和来源位置。缺少来源时间时为 `null`。两个文件按业务日期合并后再发送到流式入口。
- `input.json` 记录输入摘要、批次和行数。提供 `--models` 时，按模型摘要将冻结参数写入 `models/<model_version>.json`。未提供时仅回放行情。
- `--dwd-file` 读取含数值资产 ID 的已入库快照，需配合 `--dictionary` 指定导出的资产字典。`--daily-file` 从日特征文件中仅取原始输入。每次只处理一个行情批次。

## 复验

```sh
uv run --no-project --python 3.13 --with pyarrow==26.0.1 --with numpy==2.5.5 --with tzdata==2026.6 python -m unittest discover -s test -p test_warehouse.py
```

测试在临时目录生成小样本，检查来源与版本、长路径下的模型文件、重复输出保护和损坏输入拒绝。
