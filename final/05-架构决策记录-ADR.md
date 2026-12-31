# 05 架构决策记录（ADR）

本文汇总 Guoyuan 平台在开发与交付过程中的 **9 项核心架构决策**，每项记录背景、最终决策、替代方案与取舍、代价及验证证据。决策对应的组件选型总表见 [01-交付文档 第 5 节](01-交付文档.md#5-技术选型及理由)。

## 决策索引

| 编号 | 决策主题 | 状态 | 核心结论 |
| --- | --- | --- | --- |
| ADR-001 | 对象存储选型 | 已采纳 | 用 **SeaweedFS `4.57`（`weed mini`）** 替代 MinIO |
| ADR-002 | 消息队列协调模式 | 已采纳 | **Kafka `4.3.2` KRaft 单节点**替代 ZooKeeper 集群 |
| ADR-003 | 数据血缘实现方式 | 已采纳 | **内建于 `data-service`**（参考 OpenMetadata 模型）替代独立部署 OpenMetadata |
| ADR-004 | ClickHouse 分区与建模 | 已采纳 | 历史表**按年分区** + 特征层**宽表建模**（56/25 列 `ReplacingMergeTree`） |
| ADR-005 | 数据生命周期与清理 | 已采纳 | **拒绝自动 TTL 删除**，改为 SHA-256 归档后人工回收 |
| ADR-006 | 三路实时推送与落库时序 | 已采纳 | 行情**并行双写**、预警 **Outbox 先落库**、资讯**旁路环形缓冲** |
| ADR-007 | 两级缓存与异步刷新 | 已采纳 | 历史/特征 **Caffeine** + 资讯目录 `refreshAfterWrite=30s` + **Redis TTL 15 s** |
| ADR-008 | 监控前端展现与代理方式 | 已采纳 | 主工作台用**原生图表**，经网关管理员受限只读代理直查 Prometheus（移除 Grafana 容器） |
| ADR-009 | 服务注册与发现边界 | 已采纳 | 核心业务服务走 **Nacos**，回放与流式链路走 **Compose 容器名直连** |

---

### ADR-001：用 SeaweedFS `4.57` 替代 MinIO 作为 S3 对象存储

- **背景**：平台需用 S3 协议存储 ODS 原件、Parquet 清洗包、归档对账与 Flink Checkpoint/Savepoint，且须支持 Docker Compose 离线一键启动。
- **决策**：采用 `chrislusf/seaweedfs:4.57` 以 `weed mini` 单容器运行，划分 `guoyuan-ods`、`guoyuan-archive`、`guoyuan-state` 三个桶。
- **理由与取舍**：赛题确认允许替换 MinIO；`weed mini` 同时兼容 Python `boto3` 与 Flink `flink-s3-fs-hadoop-2.3.1.jar`，支持路径样式访问与容器重建持久化。代价为单节点模式无分布式纠删码冗余，生产多节点部署时需切换集群拓扑。
- **证据**：[03-确定技术栈](../docs/03-确定技术栈.md#对象存储选型)、`deploy/hub/warehouse.yml`。

### ADR-002：Kafka `4.3.2` 采用 KRaft 单节点，关闭自动建题

- **背景**：传统 Kafka + ZooKeeper 在单机 Compose 交付中增加了额外协调进程、状态卷与启动等待。
- **决策**：采用 `apache/kafka:4.3.2` KRaft 单节点模式，设置 `KAFKA_AUTO_CREATE_TOPICS_ENABLE=false`，由初始化任务集中创建 5 个主题并配置 `retention.ms=-1`。
- **理由与取舍**：消除 ZooKeeper 依赖并缩短冷启动；永久保留配合手动建题确保历史回放可确定性复现。代价为单节点无多副本容灾，生产需扩集群。
- **证据**：`docker-compose.stream.yml`、`deploy/hub/workbench-replay.yml`。

### ADR-003：内建轻量化数据血缘替代独立部署 OpenMetadata

- **背景**：早期曾通过 `lineage` profile 集成独立 OpenMetadata 容器（含 MySQL 233 张表及独立登录），大幅增加离线镜像体积、启动耗时与用户跳转摩擦。
- **决策**：参考 OpenMetadata 的实体、血缘边、作业执行记录与 `columnsLineage` 字段映射模型，在 `data-service` 中实时读取 MySQL 台账、ClickHouse `system.columns` 与 SeaweedFS 清单构建血缘图，工作台免登直达（PR #35）。
- **理由与取舍**：完整覆盖 ODS/DWD/DWS/ADS 与 Flink 特征/预警节点和字段映射，同时剔除重型第三方容器与二次登录。代价为不具备 OpenMetadata 全套企业级数据目录治理与定时采集工作流。
- **证据**：[09-数仓血缘设计](../docs/09-数仓血缘设计.md)、`WarehouseLineageService.java`。

### ADR-004：ClickHouse 采用年分区与宽表建模

- **背景**：早期月分区方案产生了 **676 个分区**，回放时 `SELECT FINAL` 与批量插入频繁竞争；同时特征计算输出数十项指标。
- **决策**：新卷统一改为 `toYear(trade_date)` / `toYear(observation_date)` 年分区（活跃业务年收敛至约 57 个分区）；特征层采用 **56 列** `dws_asset_daily_feature` 与 **25 列** `dws_market_daily_feature` 宽表，`ReplacingMergeTree` 按修订号合并。
- **理由与取舍**：显著减少小分区数与后台 merge 压力，并消除看板和回放查询的多表 `JOIN`。代价为单行更宽、写入字节数略增，且查询最新修订需依赖 `FINAL` 或发布批次视图。
- **证据**：[回放性能实验](../docs/15-工作台回放性能实验记录.md#交接剖析)、`deploy/hub/features.sql`。

### ADR-005：拒绝自动按日 TTL 删除，采用归档后人工回收

- **背景**：生命周期评审曾评估为 ClickHouse 明细和迟到审计表配置自动按日/接收时间 TTL 清理。
- **决策**：**否定自动 TTL 删除**（`3e80485`），改为整体保留历史、已发布特征与迟到审计，复用带 SHA-256 的原件、清洗包与特征恢复包归档，仅在确认无引用后人工按批次回收。
- **理由与取舍**：独立架构审查发现自动按日删除会破坏全历史复现、迟到计数准确性以及发布包 SHA-256 校验。代价为磁盘占用随历史增长，需依赖离线归档策略管理容量。
- **证据**：[04-表格名](../docs/04-表格名.md#数据生命周期与归档)、[01-交付文档 第 8 节](01-交付文档.md#8-ai-协作与工程质量)。

### ADR-006：按一致性与延迟将实时链路拆为三条独立路径

- **背景**：行情特征帧追求低延迟推送，高波动预警要求零丢失与可审计，实时资讯流量较大且与日窗口特征无关。
- **决策**：
  1. **行情/特征**：Flink 算完后 `QUOTES` 侧输出写 `guoyuan.replay.quotes.v1` → 内存 `TreeMap`（25/100 ms 节流）直推 `/ws/replay`，与 ClickHouse 写入**并行解耦**。
  2. **高波动预警**：`alert-service` 采用 **Outbox 模式**，先同事务写 MySQL `risk_daily` 与 `alert_event`（`published_at=NULL`），再发 Kafka `alert.triggered`，确认后回填并支持重启补发。
  3. **实时资讯**：走独立主题 `news.received`（PR #27），不进入 Flink，由 `NewsBridge` 维护 50 条内存环形缓冲并支持 HTTP 重连补读。
- **理由与取舍**：每类数据采用最匹配的语义，避免「一刀切」导致行情被落库拖慢或预警丢失。代价为维护三条消费桥接逻辑与各自的轮次对齐/去重机制。
- **证据**：`DailyJob.java`、`ReplayQuotes.java`、`Ledger.java`、`NewsBridge.java`、[01-交付文档 第 4 节](01-交付文档.md#冷热存储分层与写入推送时序)。

### ADR-007：两级缓存与资讯目录异步刷新（`refreshAfterWrite`）

- **背景**：JMeter 基线压测 150 线程全局 p95 为 **452 ms**，热点为 `/api/data/sources`（1,568 ms）、`history`（695 ms）、`importance`（503 ms）。
- **决策**：`data-service` 对不可变历史批次与特征读路径加 Caffeine（8 MiB / 10 min，命中核对发布批次），对 950,335 条资讯聚合目录加 `LoadingCache`（`refreshAfterWrite=30s`、`expireAfterWrite=120s`）；`feature-service` 最新快照用 Redis（TTL 15 s，故障回退 ClickHouse）。
- **理由与取舍**：预热稳态 150/200 线程全局 p95 由 452 ms 降至 **16 ms**（`09adac0` 最终复验进一步达 **10 / 9 ms**），`≥50 ms` 从 3,358 次归零。代价为资讯目录最多存在 30 秒最终一致窗口（结构化数据仍实时感知批次切换）。
- **证据**：[04-性能优化与压测报告](04-性能优化与压测报告.md#3-api-响应时间优化与-jmeter-对照)、`SourceCatalogController.java`、`Projection.java`。

### ADR-008：主工作台采用原生监控图表并切换为网关只读 Prometheus 代理（移除 Grafana）

- **背景**：原运行监控页嵌入 Grafana iframe，存在视觉风格割裂、主题切换不连贯及二次交互摩擦；同时独立 Grafana 容器在仅承担数据源转发时属于冗余开销。
- **决策**：PR #39 新增原生监控页（`MonitoringPage.tsx`），PR #41 进一步移除集成栈中的 Grafana 容器，改由 `api-gateway` 提供仅管理员可访问的受限只读代理路由（`GET /api/monitoring/prometheus/query`、`query_range` → Prometheus `/api/v1/*`，剥离认证头）。
- **理由与取舍**：统一工作台交互并支持服务卡片聚焦、占比视图与 JVM/HikariCP 表格，不向浏览器直接暴露 Prometheus 端口，同时减少离线镜像数量与容器内存开销。代价为不再内置 Grafana 自由拖拽仪表盘编辑器（压测期保留的 Grafana 独立看板归档截图仍收录于压测报告）。
- **证据**：`frontend/src/monitoring/`、`backend/api-gateway/src/main/resources/application.yml`、`stream-frontend/tests/workbench-monitoring.spec.ts`、[监控截图](04-性能优化与压测报告.md#6-监控仪表盘截图)。

### ADR-009：核心业务服务走 Nacos，流式与回放链路固定容器名直连

- **背景**：`auth-service`、`data-service`、`push-service` 和 `api-gateway` 原先基于 Spring Cloud Alibaba 构建，而 Flink/回放/预警属于独立 `features` 网络。
- **决策**：在 `warehouse` 网络保留 Nacos `v3.1.1` 供核心业务服务动态注册并由网关 `lb://` 发现（网关自身关闭注册）；流式与回放链路（`feature-service`、`alert-service`、`replay-*`）采用 Compose 固定服务名直连。
- **理由与取舍**：满足赛题服务注册发现能力且不强行改造独立流计算链，避免跨网络依赖环路。代价为平台存在两套服务寻址约定，已在部署文档中明确区分。
- **证据**：`deploy/hub/warehouse.yml`、`backend/api-gateway/src/main/resources/application.yml`。
