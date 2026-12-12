# 历史回放

从 DWD 归档按批次和时间范围读取数据，按事件时间发布到 Kafka，用于验证和演示 Flink 作业。

用 [prepare.py](prepare.py) 校验行情并导出有序观测和可选的冻结模型。Kafka 发布器位于 [Replay.java](../../flink-jobs/src/main/java/org/guoyuan/stream/Replay.java)。输入与复验命令见[任务二流式联调](../../docs/09-任务二流式联调.md)。
