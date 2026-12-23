# Guoyuan

多资产市场状态监控平台。

## 一键启动

本地交付包默认在 `cleaned-data/warehouse/`。首次启动前，在根目录 `.env` 中设置 `GUOYUAN_AUTH_ADMIN_USERNAME` 和 `GUOYUAN_AUTH_ADMIN_PASSWORD`（密码至少 15 个字符）。数据包已就位时，执行以下命令。

```sh
docker compose up --build -d --wait
```

打开 [市场状态监控平台](http://127.0.0.1:18000/)，使用管理员账号登录。Compose 自动启动存储、导入历史数据、注册发现、后端微服务及 Nginx 前端。需要同时启动 OpenMetadata 时，添加 `--profile lineage`。

交付环境可同时恢复资讯数据和全文索引。将资讯交付包放在 `cleaned-data/content-delivery/release/` 后启动。

```sh
docker compose --profile content-delivery up --build -d --wait import-content frontend adminer
```

启动时导入结构化历史数据，再从资讯交付包恢复数据库、正文和预建索引。交付包生成、恢复和耗时日志见[资讯数据交付](deploy/README.md#资讯数据交付)。

导入完成后 Compose 启动 MySQL 的浏览器入口。`docker compose logs import-history` 可查看导入结果。MySQL 和 ClickHouse 使用数据库 `guoyuan_data`。SeaweedFS 的 `guoyuan-ods` 桶保存原件和对账材料。

| 服务 | 本机入口 | 可查看内容 |
| --- | --- | --- |
| MySQL | [Adminer](http://127.0.0.1:18090/)，服务器 `mysql`，用户名 `guoyuan`，库名 `guoyuan_data` | 资产、指标和经济日历字典，来源及导入状态 |
| ClickHouse | [查询页面](http://127.0.0.1:18123/play)，用户名 `guoyuan`，库名 `guoyuan_data` | `dwd_asset_daily`、`dwd_indicator_value`、`dwd_calendar_release` |
| SeaweedFS | [对象浏览器](http://127.0.0.1:18888/buckets/guoyuan-ods/) | `raw/` 原件、`batches/` 对账材料、`packages/` 交付包清单 |

MySQL 和 ClickHouse 默认本机密码为 `guoyuan-local`。访问设置、重新生成数据包和校验命令见[部署说明](deploy/README.md#结构化历史数据启动)。

- [后端](backend/README.md) · API 网关、认证、查询、预警和实时推送。
- [前端](frontend/README.md) · 行情、特征和市场状态看板。
- [Flink 作业](flink-jobs/README.md) · 实时特征计算。
- [数据流水线](data-pipelines/README.md) · Python 接入、采集、回放和建模。
- [本地 WebSocket 回放器](data-pipelines/replay/README.md) · 独立启动、录制包和控制协议。
- [部署](deploy/README.md) · Compose 初始化、交付数据导入和血缘登记。
- [架构设计](docs/01-架构设计.md) · 数据流与运行方式。
