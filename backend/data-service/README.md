# 数据服务

资产、指标和来源字典读取 MySQL，日行情、指标观测和经济日历读取 ClickHouse 已就绪的历史交付批次。数据目录显示入库结果和经济日历值状态。接口参数与响应见 [数据服务设计](../../docs/backend/01-数据服务.md#首版与前端一起联调)。

## 本地运行

使用 JDK 25。在仓库根目录准备并启动 [历史数据仓库](../../README.md#启动历史数据仓库)，等待 `import-history` 执行成功，然后启动服务。

```sh
rtk proxy backend/mvnw -f backend/data-service/pom.xml spring-boot:run
```

服务默认监听 `127.0.0.1:18081`。从本机直接验证接口。

```sh
rtk proxy curl -fsS 'http://127.0.0.1:18081/api/data/assets'
rtk proxy curl -fsS 'http://127.0.0.1:18081/api/data/assets/1/daily?from=2025-11-01&to=2026-05-01'
rtk proxy curl -fsS 'http://127.0.0.1:18081/api/data/indicators'
rtk proxy curl -fsS 'http://127.0.0.1:18081/api/data/indicators/1/observations?from=2025-01-01&to=2026-01-01'
rtk proxy curl -fsS 'http://127.0.0.1:18081/api/data/calendar?date=2025-01-10'
rtk proxy curl -fsS 'http://127.0.0.1:18081/api/data/datasets'
rtk proxy curl -fsS 'http://127.0.0.1:18081/api/data/calendar/quality'
```

数据库配置沿用 `GUOYUAN_MYSQL_PORT`、`GUOYUAN_MYSQL_PASSWORD`、`GUOYUAN_CLICKHOUSE_HTTP_PORT` 和 `GUOYUAN_CLICKHOUSE_PASSWORD`。远程开发环境可用 `GUOYUAN_MYSQL_URL` 和 `GUOYUAN_CLICKHOUSE_URL` 设置完整地址，用 `GUOYUAN_OPENMETADATA_URL` 设置血缘链接的公开地址。

## 资讯查询

有已导入的资讯数据时，可以单独启用业务搜索，无需启动 OpenMetadata。

```sh
rtk proxy docker compose -f docker-compose.warehouse.yml --profile content up -d --wait openmetadata-search
```

本机 Data Service 默认访问 `127.0.0.1:19200`，Compose 访问 `openmetadata-search:9200`。可用 `GUOYUAN_CONTENT_SEARCH_URL` 配置搜索地址。MySQL 和 SeaweedFS 提供列表与详情，搜索服务暂不可用时仍可浏览。通过网关登录后打开前端 `/content`。接口见 [资讯查询与搜索](../../docs/backend/07-资讯查询与搜索.md#页面与接口)。

早期入库的记录可运行 [摘录回填](../../data-pipelines/ingest/README.md#回填资讯列表摘录)，在列表显示源正文预览。

## GraphQL

通过网关访问 `POST /api/data/graphql`，沿用 JWT 认证及数据服务限流规则。打开 `http://127.0.0.1:18080/api/data/graphiql` 可交互查询，在 Headers 中设置 `Authorization: Bearer <accessToken>`。

资产列表样例复用 REST 接口的查询方法。

```graphql
query {
  assets {
    assetId
    name
    windCode
  }
}
```

新增查询时，在 `src/main/resources/graphql/` 下扩展 Schema，通过 `@QueryMapping` 绑定查询方法，调用已有业务逻辑。
