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
