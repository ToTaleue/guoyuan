# 数据流水线

Python 数据任务按用途组织。

- [历史数据接入](ingest/README.md) · 读取、清洗、标准化和归档。
- [数据清洗任务](cleaning/README.md) · 按源文件记录核查、修正和补充数据。
- [实时采集](collectors/README.md) · 接入实时行情和资讯。
- [历史回放](replay/README.md) · 将已归档的明细按事件时间送入 Kafka。
- [市场状态建模](modeling/README.md) · 训练模型并生成状态结果。
