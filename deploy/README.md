# 部署

根目录 `docker-compose.yml` 是计划中的一键启动入口。基础设施就绪后，依次初始化和迁移、导入并校验交付数据，再启动查询服务。OpenMetadata 通过 `lineage` profile 启用。

- [初始化](init/README.md) · 准备存储桶、Kafka topic 和数据库结构。
- [首批行情导入](import-data/README.md) · 用独立 Compose 校验行情批次并写入各存储。
- [OpenMetadata](openmetadata/README.md) · 登记数据资产和历史血缘。

运行顺序和验收要求见[一键启动与验收](../docs/03-确定技术栈.md#一键启动与验收)。
