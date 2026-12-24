# Flink 作业

Java Flink 作业、运行参数和提交脚本。作业消费 Kafka 实时或回放数据，按事件时间计算特征，结果写入 ClickHouse DWS。Checkpoint 和 Savepoint 存在 SeaweedFS。

当前入口为 `org.guoyuan.stream.DailyJob`。Java 17 运行 Flink 2.3.1，使用单分区日结束标记、事件时间窗口和按资产保存的滚动状态。回放及恢复命令见[任务二流式联调](../docs/09-任务二流式联调.md)。
