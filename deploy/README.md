# 部署

根目录 `docker-compose.yml` 提供[任务二流式联调](../docs/09-任务二流式联调.md)。默认启动基础设施、Java Flink、预警服务与只读看板。`replay` 开启历史回放，`archive` 提供 [SeaweedFS 归档工具](../docs/11-任务二高波动预警与归档.md)。初始化任务在命名卷中生成本地凭据。MySQL 已接入预警与相关版本记录，完整交付包导入和 OpenMetadata 仍按团队方案推进。

- [初始化](init/README.md) · 准备存储桶、Kafka topic 和数据库结构。
- [交付数据导入](import-data/README.md) · 校验数据包并写入各存储。
- [OpenMetadata](openmetadata/README.md) · 登记数据资产和历史血缘。

运行顺序和验收要求见[一键启动与验收](../docs/03-确定技术栈.md#一键启动与验收)。
