# API 网关（`api-gateway`）

作为看板统一入口，校验 JWT、执行限流，并转发业务 API 请求和 WebSocket 连接。

## 数据血缘联动

网关将看板的来源和血缘查询统一路由到 `data-service`（`/api/data/lineage/**`），随默认启动直接可用，无需额外启用外部血缘服务。 [血缘技术方案](../03-确定技术栈.md#数据血缘) · [数仓血缘设计](../09-数仓血缘设计.md)

## API 限流

接入 Alibaba Sentinel 1.8.9 和 Sentinel Dashboard，按网关路由控制 QPS，超过额度返回 HTTP `429`。默认额度及控制台使用见 [API 网关 README](../../backend/api-gateway/README.md#sentinel-限流)。
