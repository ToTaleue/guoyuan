# 数据流水线

- [历史数据接入](ingest/README.md) · 清洗脚本与入库契约。
- [数据清洗任务](cleaning/README.md) · 逐文件核查结果、补丁与参考数据。
- [实时采集](collectors/README.md) · 接入实时行情和资讯。
- [历史回放](replay/README.md) · 将已归档的明细按事件时间送入 Kafka。
- [市场状态建模](modeling/README.md) · 训练模型并生成状态结果。
- [高波动预警](../docs/11-任务二高波动预警与归档.md#冻结和对账) · 按时间前推验证、冻结规则并生成离线复盘页。
- [回放归档](../docs/11-任务二高波动预警与归档.md#seaweedfs-归档和恢复) · 校验来源，将输入与规则存入 SeaweedFS 并恢复。
