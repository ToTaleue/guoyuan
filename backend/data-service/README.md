# 数据服务

资产、指标和来源字典读取 MySQL，日行情、指标观测和经济日历读取 ClickHouse 已就绪的历史交付批次。数据目录显示入库结果、逐文件来源和跨来源质量检查。接口参数与响应见 [数据服务设计](../../docs/backend/01-数据服务.md#首版与前端一起联调)。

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

| 查询 | 用途 |
| --- | --- |
| `assets`、`datasets` | 获取资产 ID、度量和就绪批次 ID |
| `dailyPrices`、`indicators`、`indicatorObservations`、`calendar` | 获取日行情、指标目录及观测、单日经济日历 |
| `content` | 按来源、日期或资产筛选资讯与研报，使用 `nextCursor` 翻页 |
| `featureHistory` | 按批次、资产及度量查询历史特征，可传交易日或向前分页 |
| `marketStates` | 按批次查询最多 60 天的市场状态，包含起止日期 |
| `dataQuality` | 获取数据目录使用的分来源质量报告 |

```graphql
query Workbench($asset: ID!, $batch: ID!) {
  dailyPrices(assetId: $asset, from: "2025-06-25", to: "2025-06-26", batchId: $batch) {
    points { tradeDate value sourceFileId sourceLine }
  }
  featureHistory(assetId: $asset, batchId: $batch, measure: "close", tradeDate: "2025-06-25") {
    tradeDate featureVersion volatility20 qualityStatus
  }
  marketStates(batchId: $batch, from: "2025-06-25", to: "2025-06-25") {
    assetId tradeDate stateName
  }
}
```

`from` 和 `to` 使用 ISO 日期。行情、指标和内容日期筛选使用左闭右开区间。ID、大整数计数和源精度小数使用字符串。GraphQL 沿用 REST 的日期范围、分页和批次检查，并限制单条请求的查询复杂度。本地服务通过 `GUOYUAN_FEATURE_URL` 连接特征服务私有 HTTP 入口，默认地址为 `http://127.0.0.1:18765`，集成 Compose 已配置容器地址。

## 数据质量

通过网关访问 `GET /api/data/quality` 或 GraphQL `dataQuality`，也可在工作台打开「数据目录 → 数据质量监控」。检查按页面请求生成并缓存一分钟。工作台 Compose 自动以只读方式挂载所选内容包的清单，本地运行可用 `GUOYUAN_QUALITY_CONTENT_MANIFEST` 指定同一文件。数据源不可用或缺少对账基准时显示「未核验」或「数据暂不可用」。检查口径和验收结果见 [交付文档](../../final/01-交付文档.md#数据覆盖与质量监控)。
