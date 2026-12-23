# API 网关（`api-gateway`）

作为看板统一入口，校验 JWT、执行限流，并转发业务 API 请求和 WebSocket 连接。

## OpenMetadata 联动

网关将看板的来源和血缘查询路由到对应的业务服务。OpenMetadata 通过 `lineage` profile 启用，默认启动仍提供业务查询。 [血缘技术方案](../03-确定技术栈.md#数据血缘) · [OpenMetadata 部署](../../deploy/openmetadata/README.md)

## API 限流

接入 Alibaba Sentinel 1.8.9 和 Sentinel Dashboard，按网关路由控制 QPS，超过额度返回 HTTP `429`。默认额度及控制台使用见 [API 网关 README](../../backend/api-gateway/README.md#sentinel-限流)。
