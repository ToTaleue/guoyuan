# Guoyuan

多资产市场状态监控平台。

## 一键启动

将三个交付包放到以下目录。

| 目录 | 内容 |
| --- | --- |
| `cleaned-data/warehouse/` | 清洗后的历史行情、指标和经济日历 |
| `cleaned-data/feature-package/` | 对应历史批次的预计算特征、市场状态和事件 |
| `cleaned-data/content-delivery/release/` | 资讯记录、正文和全文搜索快照 |

在根目录 `.env` 中设置 `GUOYUAN_AUTH_ADMIN_USERNAME` 和 `GUOYUAN_AUTH_ADMIN_PASSWORD`（15 至 256 个字符）。尚无 `.env` 时可执行 `python deploy/hub/create_env.py` 生成随机凭据。在仓库根目录执行以下命令。

```sh
docker compose up --build -d --wait --wait-timeout 1800
```

打开 [市场状态监控平台](http://127.0.0.1:18000/)，登录后可在同一个工作台查看清洗后的行情、指标和日历，查询历史特征、状态与事件，并搜索资讯。首次启动会导入三个交付包，检查完成后再启动前端。可用 `docker compose logs import-history import-content publish-features` 查看导入进度。

在 `docker compose` 后添加 `--profile lineage` 可在同一个项目启用 OpenMetadata 血缘。核对整套特征查询可运行 `docker compose run --rm --no-deps --build verify-workbench`。数据包路径覆盖和单独操作仓库见 [部署说明](deploy/README.md)。

完整历史回放使用 `docker-compose.hub-replay.yml`，模拟数据及恢复演示使用 `docker-compose.stream.yml`。回放与工作台同时运行时使用不同端口。 [结果打包和回放验收](docs/14-Flink特征入仓与血缘整合.md#启动与导出)

任务二可在独立回放中启用四指数跨资产确认和持续风险提醒，详见[状态识别与高波动预警对照](docs/15-任务二状态识别与预警对照.md)。可选的[首发增强档](docs/16-任务二首次风险发现与召回.md)保留原提醒，单独评估提前发现、召回提升和误报成本。

首发增强档支持[平静期风险识别与低分排序](docs/17-任务二平静期风险识别与低分排序.md)。在实时看板按风险分筛选低首发分样本，在工作台比较三套复核清单。复核不发通知。

[跨市场冲击与风险段首发](docs/18-任务二跨市场冲击与风险段首发.md)提供离线联合观察、历史对照和新批次补验流程。正式预警规则保持不变。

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
