# 特征服务

提供历史和最新特征、特征版本及市场状态查询。历史结果读 ClickHouse，热点特征可从 Redis 读取。

本机联调使用 JDK 25 与 Spring Boot，镜像内包含看板静态文件。HTTP 和 WebSocket 入口见[服务和验证](../../docs/09-任务二流式联调.md#服务和验证)。
