# Guoyuan

多资产市场状态监控平台。

- [后端](backend/README.md) · API 网关、认证、查询、预警和实时推送。
- [前端](frontend/README.md) · 行情、特征和市场状态看板。
- [Flink 作业](flink-jobs/README.md) · 实时特征计算。
- [数据流水线](data-pipelines/README.md) · Python 接入、采集、回放和建模。
- [部署](deploy/README.md) · Compose 初始化、交付数据导入和血缘登记。
- [架构设计](docs/01-架构设计.md) · 数据流与运行方式。

## 本地演示任务二

在新检出的仓库根目录执行 `docker compose --profile replay up --build -d`，打开 [市场状态看板](http://127.0.0.1:18765)。默认生成 4 条模拟序列。运行 `python test/accept_stream.py --late 0` 核对消息、日线、状态与缓存。

接入任务一行情、冻结状态模型与故障演练见[任务二流式联调](docs/09-任务二流式联调.md)。预警规则、历史效果及 SeaweedFS 恢复见[高波动预警与归档](docs/11-任务二高波动预警与归档.md)。
