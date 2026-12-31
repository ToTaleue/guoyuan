# Guoyuan

多资产市场状态监控平台。

## 一键启动

本机需安装 Docker Engine（或 OrbStack / Docker Desktop）、Docker Compose v2 和 Python 3。完整工作台验收使用 10 vCPU、约 8 GiB Docker 内存及四个交付包，首次构建需要访问镜像与依赖仓库。

将四个交付包放到以下目录。

| 目录 | 内容 |
| --- | --- |
| `cleaned-data/warehouse/` | 清洗后的历史行情、指标和经济日历 |
| `cleaned-data/feature-package/` | 对应历史批次的预计算特征、市场状态和事件 |
| `cleaned-data/content-delivery/release/` | 资讯记录、正文和全文搜索快照 |
| `data/workbench-news-linked-replay/` | 实时回放输入（行情、指标及冻结模型，可选资讯） |

回放包可按[准备步骤](deploy/README.md#实时回放与预警)从历史包和特征包生成，需要覆盖目录时设置 `REPLAY_DIR`。已有清洗后的资讯 JSONL 时可加 `--content` 同步准备资讯流。

首次启动执行 `python deploy/hub/create_env.py`，在根目录 `.env` 生成随机的管理员、数据库和对象存储凭据。已有 `.env` 请按 [凭据升级说明](deploy/README.md#本地凭据) 补齐配置。管理员密码需为 15 至 256 个字符。仅本机 HTTP 演示可在 `.env` 设置 `GUOYUAN_SECURE_COOKIE=false`，HTTPS 保持默认值。在仓库根目录执行以下命令。

```sh
docker compose up --build -d --wait --wait-timeout 1800
```

打开 [市场状态监控平台](http://127.0.0.1/)（默认通过统一 80 端口反代前端、`/api`、`/ws`与 `/swagger-ui.html`；如需改用其他宿主机端口，可在 `.env` 设置 `GUOYUAN_FRONTEND_PORT`），登录后可在同一个工作台查看清洗后的行情、指标和日历，查询历史特征、状态与事件，搜索资讯并体验实时回放。首次启动导入历史、特征和资讯包，并加载实时回放输入。可用 `docker compose logs import-history import-content publish-features` 查看导入进度。

登录页提供免密的「体验登录」（`USER` 角色），可在 `.env` 设置 `GUOYUAN_DEMO_LOGIN_ENABLED=false` 关闭。普通用户和体验账号可查看行情、态势、资讯、特征与预警，以及启动、继续和重置回放。数据资产、数据血缘、源文件核对与下载、回放链路状态、运行监控和创建账号仅对管理员开放。

网关 API 文档入口为 [Swagger UI](http://127.0.0.1/swagger-ui.html)（本机直连端口 `http://127.0.0.1:18080/swagger-ui.html` 仍保留），特征查询契约见 [OpenAPI](docs/13-任务二特征查询接口.yaml)。

Prometheus 随工作台启动。管理员登录后可从「运行监控」查看请求量、延迟、错误率和 JVM 指标，监控请求通过管理员专用的 `/api/monitoring/prometheus/query` 和 `/api/monitoring/prometheus/query_range` 访问 Prometheus。

数据血缘已内置于工作台「数据血缘」页（参考 OpenMetadata 模型，由 `data-service` 直接读取数仓元数据，无需单独部署血缘服务）。核对整套特征查询可运行 `docker compose run --rm --no-deps --build verify-workbench`。数据包路径覆盖和单独操作仓库见 [部署说明](deploy/README.md)。

工作台的「实时回放」支持启动赛题历史行情回放，查看日行情更新和高波动预警。准备方式见 [实时回放与预警](deploy/README.md#实时回放与预警)。

完整历史回放使用 `docker-compose.hub-replay.yml`，模拟数据及恢复演示使用 `docker-compose.stream.yml`。回放与工作台同时运行时使用不同端口。 [结果打包和回放验收](docs/14-Flink特征入仓与血缘整合.md#启动与导出)

任务二可在独立回放中启用四指数跨资产确认和持续风险提醒，详见[状态识别与高波动预警对照](docs/20-任务二状态识别与预警对照.md)。可选的[首发增强档](docs/21-任务二首次风险发现与召回.md)保留原提醒，单独评估提前发现、召回提升和误报成本。

首发增强档支持[平静期风险识别与低分排序](docs/22-任务二平静期风险识别与低分排序.md)。在工作台比较三套复核清单。复核不发通知。

[跨市场冲击与风险段首发](docs/23-任务二跨市场冲击与风险段首发.md)提供离线联合观察、历史对照和新批次补验流程。正式预警规则保持不变。

- [后端](backend/README.md) · API 网关、认证、查询、预警和实时推送。
- [前端](frontend/README.md) · 历史行情、指标和数据血缘。
- [任务二联调与验收](docs/12-任务二特征联调与验收.md) · 跨资产、技术指标、模型解释、事件、字典与研究回测。
- [任务二工作台验收](docs/19-任务二工作台验收.md) · 复核跨市场冲击、冻结版本、预警隔离和服务监控。
- [任务二 OpenAPI 3.1](docs/13-任务二特征查询接口.yaml) · 通过 JWT 网关查询就绪行情批次，保留字符串资产 ID、Wind 代码和模型输入质量。
- [Flink 作业](flink-jobs/README.md) · 实时特征计算。
- [数据流水线](data-pipelines/README.md) · Python 接入、采集、回放和建模。
- [本地 WebSocket 回放器](data-pipelines/replay/README.md) · 独立启动、录制包和控制协议。
- [部署](deploy/README.md) · Compose 初始化、交付数据导入和血缘登记。
- [架构设计](docs/01-架构设计.md) · 数据流与运行方式。

## 任务二回放

已有清洗包时，按[历史交付包接入步骤](docs/09-任务二流式联调.md#直接使用历史交付包)生成离线特征、模型与回放输入。任务二使用独立的 `docker-compose.stream.yml`。旧版回放配置请将 `.env` 中的 `COMPOSE_PROJECT_NAME` 改为 `STREAM_PROJECT_NAME`，避免仓库复用旧项目及数据卷。

在新检出的仓库根目录执行 `docker compose -f docker-compose.stream.yml --profile replay up --build -d`，通过 [回放流接口](http://127.0.0.1:18765/api/stream/health) 检查链路。默认生成 4 条模拟序列。运行 `python test/accept_stream.py --late 0` 核对消息、日线、状态与缓存。

接入任务一行情、冻结状态模型与故障演练见[任务二流式联调](docs/09-任务二流式联调.md)。预警规则、历史效果及 SeaweedFS 恢复见[高波动预警与归档](docs/11-任务二高波动预警与归档.md)。

## 交付文档与加分材料索引

- [交付规则与核对清单](final/00-交付规则.md)
- [产品及技术方案文档](final/01-交付文档.md)
- [性能优化与 JMeter 压力测试报告](final/04-性能优化与压测报告.md)
- [架构决策记录（ADR）](final/05-架构决策记录-ADR.md)
- [单元测试覆盖率、安全验收与外部数据说明](final/06-单元测试覆盖率与安全验收摘要.md)
- [架构与加分项 HTML 演示稿](final/slides/architecture-deck.html)
