# Guoyuan

多资产市场状态监控平台。

## 一键启动含任务二的工作台

准备 Docker Compose 及完整历史交付包 `cleaned-data/warehouse/`。在根目录 `.env` 中设置 `GUOYUAN_AUTH_ADMIN_USERNAME` 和 `GUOYUAN_AUTH_ADMIN_PASSWORD`（15 至 256 个字符）。首次部署、尚无 `.env` 时可用 `python deploy/hub/create_env.py` 生成随机凭据。其他位置的历史包可用 `GUOYUAN_PACKAGE_DIR` 指向。然后在根目录执行

```sh
docker compose -f docker-compose.hub.yml --profile lineage up --build -d --wait --wait-timeout 600
```

登录[主工作台的特征分析](http://127.0.0.1:18000/features)，或直接打开[独立回放看板](http://127.0.0.1:18765/)。同一 Compose 工程共用一套 ClickHouse、MySQL 和 SeaweedFS，导入历史包、准备模型和预警规则、回放并发布 DWS／ADS 结果。启用 `lineage` profile 后注册已发布批次的 OpenMetadata 血缘。用 `docker compose -f docker-compose.hub.yml logs verify-workbench` 查看验收摘要，停止用 `docker compose -f docker-compose.hub.yml stop`。请勿分享凭据文件。

开发时也可用 `uv run --python 3.13 --no-project start.py` 在本机准备产物并启动两个隔离的工程。上述入口任选其一。旧版回放请保留原卷，换新项目名和端口。详见[启动参数、特征接口与验收结果](docs/12-任务二特征联调与验收.md)。

## 单独启动历史数据工作台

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
- [前端](frontend/README.md) · 历史行情、指标和数据血缘。
- [任务二回放看板](stream-frontend/README.md) · 流式特征、市场状态和高波动预警。
- [任务二联调与验收](docs/12-任务二特征联调与验收.md) · 跨资产、技术指标、模型解释、事件、字典与研究回测。
- [任务二 OpenAPI 3.1](docs/13-任务二特征查询接口.yaml) · 通过 JWT 网关查询就绪行情批次，保留字符串资产 ID、Wind 代码和模型输入质量。
- [Flink 作业](flink-jobs/README.md) · 实时特征计算。
- [数据流水线](data-pipelines/README.md) · Python 接入、采集、回放和建模。
- [本地 WebSocket 回放器](data-pipelines/replay/README.md) · 独立启动、录制包和控制协议。
- [部署](deploy/README.md) · Compose 初始化、交付数据导入和血缘登记。
- [架构设计](docs/01-架构设计.md) · 数据流与运行方式。

## 任务二回放

已有清洗包时，按[历史交付包接入步骤](docs/09-任务二流式联调.md#直接使用历史交付包)生成离线特征、模型与回放输入。任务二使用独立的 `docker-compose.stream.yml`。旧版回放配置请将 `.env` 中的 `COMPOSE_PROJECT_NAME` 改为 `STREAM_PROJECT_NAME`，避免仓库复用旧项目及数据卷。

在新检出的仓库根目录执行 `docker compose -f docker-compose.stream.yml --profile replay up --build -d`，打开 [市场状态看板](http://127.0.0.1:18765)。默认生成 4 条模拟序列。运行 `python test/accept_stream.py --late 0` 核对消息、日线、状态与缓存。

接入任务一行情、冻结状态模型与故障演练见[任务二流式联调](docs/09-任务二流式联调.md)。预警规则、历史效果及 SeaweedFS 恢复见[高波动预警与归档](docs/11-任务二高波动预警与归档.md)。
