# OpenMetadata 初始化

放置 `lineage` profile 使用的初始化脚本。OpenMetadata 就绪后，先用交付数据包里的资产映射登记 ClickHouse 表、Kafka topic 和 SeaweedFS 归档，再导入历史 OpenLineage 事件。初始化任务应支持重复执行。
