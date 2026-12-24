# 预警服务

消费 Java Flink 输出的 `guoyuan.risk.features.v1`，按冻结的高波动规则评估每个有效资产日。JDK 25 和 Spring Boot 运行时由根目录 Compose 提供，启动和复核步骤见[高波动预警与归档](../../docs/11-任务二高波动预警与归档.md)。

- MySQL 保存 `feature_version`、`feature_definition`、`model_version` 与 `alert_rule`。规则版本由参数文件摘要和档位生成，消费组与之绑定。内部 `GET /catalog` 提供[版本字典与上架状态](../../docs/12-任务二特征联调与验收.md#查询与版本)。
- `risk_daily` 和待发 `alert_event` 同事务提交。事件 ID 由批次、资产、指标、观测日、类型、特征版本、模型版本及规则版本生成。发布到 `alert.triggered`，Kafka 确认后更新发送时间。下游按事件 ID 幂等处理。
- 只读入口 `GET /alerts/status` 与 `GET /alerts` 仅在服务网络内可用。看板通过特征服务代理访问。无效输入会阻止提交消费位置，需核对源快照和特征版本。每个工程部署一个发布器。
