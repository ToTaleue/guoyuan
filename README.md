# Guoyuan

多资产市场状态监控平台。

## 一键启动

本地交付包默认在 `cleaned-data/warehouse/`。首次启动前，在根目录 `.env` 中设置 `GUOYUAN_AUTH_ADMIN_USERNAME` 和 `GUOYUAN_AUTH_ADMIN_PASSWORD`（密码至少 15 个字符）。数据包已就位时，执行以下命令。

```sh
docker compose up --build -d --wait
```

打开 [市场状态监控平台](http://127.0.0.1:18000/)，使用管理员账号登录。Compose 自动启动存储、导入历史数据、注册发现、后端微服务及 Nginx 前端。需要同时启动 OpenMetadata 时，添加 `--profile lineage`。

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
- [部署](deploy/README.md) · Compose 初始化、交付数据导入和血缘登记。
- [架构设计](docs/01-架构设计.md) · 数据流与运行方式。

## 任务二回放

已有清洗包时，按[历史交付包接入步骤](docs/09-任务二流式联调.md#直接使用历史交付包)生成离线特征、模型与回放输入。任务二使用独立的 `docker-compose.stream.yml`。旧版回放配置请将 `.env` 中的 `COMPOSE_PROJECT_NAME` 改为 `STREAM_PROJECT_NAME`，避免仓库复用旧项目及数据卷。

在新检出的仓库根目录执行 `docker compose -f docker-compose.stream.yml --profile replay up --build -d`，打开 [市场状态看板](http://127.0.0.1:18765)。默认生成 4 条模拟序列。运行 `python test/accept_stream.py --late 0` 核对消息、日线、状态与缓存。

接入任务一行情、冻结状态模型与故障演练见[任务二流式联调](docs/09-任务二流式联调.md)。预警规则、历史效果及 SeaweedFS 恢复见[高波动预警与归档](docs/11-任务二高波动预警与归档.md)。
