# 实时采集与资讯回放

接入实时行情与资讯事件，规范化后写入 Kafka 或回放输入。按用途将行情事件送往 Flink 计算，将资讯事件通过旁路主题 `news.received` 推送至工作台。首版按照 [实时采集事件契约](../../docs/12-实时采集事件契约.md) 联调。

## 本地回放 Collector

回放器通过两路 WebSocket 发送统一事件。`replay_collector.py` 在本地 JSONL 完整写入并 flush 后确认原消息，输出可直接作为后续 Kafka 发布器的输入。

```sh
rtk proxy uv run --script data-pipelines/collectors/replay_collector.py \
  --server http://127.0.0.1:18086 \
  --output cleaned-data/replay-events/events.jsonl
```

输出的每行包含 `topic`、`key` 和符合[实时采集事件契约](../../docs/12-实时采集事件契约.md)的 `value`。回放器会在写入失败或连接中断时保留未确认的序号，重连后重复发送同一事件。

## 历史与模拟资讯旁路回放

- `news_matching.py`：维护 39 个标的的别名、边界匹配与情绪/预警规则。
- `replay_news.py`：由 `data-pipelines/replay/prepare.py` 调用，将赛题历史资讯（并关联主库 `content_id`）生成确定性的 `news.ndjson`，随日行情回放写入独立旁路 Kafka 主题 `news.received`，不进入 Flink 计算链路。
