# Flink 特征入仓与血缘整合

**首版实现 · 2026-12-24**

正式交付共用现有仓库的 ClickHouse、MySQL 和 SeaweedFS。ClickHouse 存历史 DWD、计算特征 DWS 和状态结果 ADS，MySQL 可按服务保留业务库，SeaweedFS 按桶区分原件、归档与 Flink 检查点。Kafka 负责回放和流式传输，Flink 负责计算，Redis 缓存热数据。工作台继续通过特征 API 查询。日频查询按已发布结果批次和交易日定位。 [现有联调部署](../docker-compose.hub.yml) · [目标启动方式](03-确定技术栈.md#一键启动与验收)

## 合并前的 Flink 产出

| 产出 | 内容 | 正式入仓要处理的差异 |
| --- | --- | --- |
| 单资产日频特征 | 价格日收益率或国债收益率基点变化、滚动波动率、动量、回撤、均线、突破、MACD、RSI、布林带等。当前和状态结果共用 `guoyuan.daily`。 | DWS 的粒度、特征版本及行情关联键。离线和流式同名字段需核对口径。 |
| 跨资产日频特征 | 四指数相关和协方差、风险偏好、国债期限利差、商品期货成交额与流动性。当前写 `guoyuan.market_group`。 | 按市场日保存，还是按权益、利率、商品各自的粒度落表。资产行情与成交额各有来源批次。 |
| 市场状态与模式事件 | 用冻结模型推断状态，保存距离、分离度和特征贡献。冲击、状态切换等事件目前也在 `daily`，Flink CEP 的匹配证据单独写 `cep_match`。 | ADS 中状态、解释、事件证据的关系，以及是否需要独立保存逐日模型输入。 |
| 高波动预警、迟到审计 | Flink 将风险向量发给 Kafka，预警服务评分并把判断和投递记录存 MySQL。迟到观测单独写 ClickHouse `late`。 | 保留预警事务与投递语义，定义迟到审计的资产和留存范围。 |

[流式作业](../flink-jobs/src/main/java/org/guoyuan/stream/DailyJob.java#L85) · [当前建表 SQL](../deploy/init/01-schema.sql) · [预警入账](../backend/alert-service/src/main/java/org/guoyuan/alerts/Ledger.java#L52)

## 冻结模型和预警参数

| 产物 | 要保留的内容 |
| --- | --- |
| `models.json`、`replay/models/<model_version>.json` | 每个资产的有序特征列表、标准化均值和尺度、PCA 投影矩阵、三个 K-means 簇中心及状态名称、训练期 20 日波动率第 95 分位。保留训练截止日、资产、计量类型、单位、特征版本及模型摘要。Flink 读取冻结参数做推断。 |
| `rule.json`、`rule.sha256` | 高波动预警的逻辑回归系数、关注阈值和各档位的触发阈值。由预警服务加载。保留规则档位及 `rule_version`，同时保存可回查的验证报告。 |
| `manifest.json`、`report.json` 和离线 Parquet | 记录交付包、来源批次、输出行数和文件摘要。用于核对冻结产物、回放输入和入仓结果是否匹配。 |

已从本机 `guoyuan-flink-integration_prepared` 卷只读核验 39 份回放模型、离线清单所列文件和 `rule.json` 的摘要。它们对应当前 v2 历史包 `5f7a7016…`，行情批次 `89888be7…`。正式交付可复用这批冻结参数，切表或迁库无需重新训练。 [模型参数生成](../data-pipelines/modeling/regime/model.py#L92) · [规则冻结与对账](11-任务二高波动预警与归档.md#冻结和对账) · [回放产物校验](../start.py#L42)

## 回放成本和首批装载

同批 39 个资产共 332,218 条 Kafka 消息、314,269 条唯一日线、22,862 条模型状态。已有单分区、单并行度、空目标表、无日间等待的四次测试，从首条 Kafka 消息创建到最后一条日线写入约 **26–34 秒**。这个口径只覆盖回放写入阶段。正式新表的耗时、镜像构建与首次启动、预警消费追平和页面验收应分别确认。本次未重跑压测。本机保留的最近一次联调中，回放器报告发布 0 条观测，工作台验收超时，这次运行无法用于估算全量耗时。 [全量覆盖](12-任务二特征联调与验收.md#计算口径与实测覆盖) · [四轮压测记录](12-任务二特征联调与验收.md#四轮回放对照)

- **优先考虑一次全量回放。** 定表后先用带预热上下文的小批次跑通写入和查询，再用现有 DWD 交付包与冻结参数全量生成首批结果。回放在隔离的结果批次和消费环境运行，校验后再发布为正式可查询批次，历史预警不重复推送。
- **回填作为备选。** 如果新部署的端到端回放代价过高，可将已对账的同批同版本流式结果拆列回填。离线 `dws_asset_daily.parquet` 和 `ads_market_regime.parquet` 可作为对账基线，已核验这两个文件缺少当前流式表中的 MACD、RSI 和逐特征贡献等字段，单靠它们不能恢复现有特征页的完整数据。
- **交付首启从版本化结果包装载。** 全量回放可作为交付前的产物生成步骤。评审启动时装载已验收的 DWD、DWS 和 ADS，沿用历史仓库已有 DWD；回放演示另行启用。 [一键启动设计](03-确定技术栈.md#一键启动与验收)

## 血缘纳入上线验收

1. 登记 DWD 日行情和指标观测的 Parquet、回放 Kafka topic、Flink 作业、DWS 日频和跨资产特征、ADS 状态与事件。实际回放读的是交付包中的 DWD 文件，可从同一文件同时追到历史库的 DWD 表和特征计算路径。
2. 登记模型和规则产物及其版本。状态能追到 DWS 输入和冻结模型，预警能追到风险向量、冻结规则和 MySQL 事件。关键字段关联 `batch_id`、来源文件与行号、`feature_version`、`model_version` 或 `rule_version`。滚动特征另需记录输入窗口口径，当前观测的来源行只能定位窗口末日。先按已验收批次幂等登记并读回血缘边，再确认 Flink 运行事件的自动采集范围。
3. 在工作台增加特征与状态的血缘入口。抽查一条日特征、一条成交额派生的流动性特征和一条状态或预警，核对页面、目标表、OpenMetadata 边和源文件一致。 [现有血缘登记与字段映射](../deploy/openmetadata/register_lineage.py#L195) · [Flink 血缘接入设计](03-确定技术栈.md#数据血缘)

## 表与查询

| `guoyuan_data` 中的表 | 每个结果批次内的业务键 | 来源与用途 |
| --- | --- | --- |
| `dws_asset_daily_feature` | `asset_id`, `measure`, `trade_date` | 资产目录映射历史 `asset_id`，保存行情来源行和指标版本。 |
| `dws_market_daily_feature` | `trade_date`, `group_version` | 一组固定四指数、国债曲线与商品成交额。保留行情和成交额各自的批次以及成交额来源单元格。 |
| `ads_asset_daily_regime` | `asset_id`, `measure`, `trade_date` | 有效模型判定、冻结模型版本和贡献。用同批次同业务键关联 DWS，按冻结模型中的特征顺序重建模型输入。 |
| `ads_asset_pattern_event` | `asset_id`, `measure`, `trade_date`, `event_rule_id`, `event_id` | 一行记录某日触发的多种模式，通过 `event_types` 查询。 |
| `ads_asset_pattern_evidence` | `asset_id`, `measure`, `trade_date`, `event_rule_id`, `event_id` | 独立保存 Flink CEP 匹配证据。 |
| `audit_flink_late_observation` | `kafka_partition`, `kafka_offset` | 回放 topic 中的迟到观测和原始定位信息。 |

`batch_id` 保留上游数据批次。`result_batch_id` 由交付包、回放输入、冻结产物、事件配置和结果 schema 版本确定。Flink 写入临时接收表，ClickHouse 物化视图按用途分流。读取视图按 `feature_result_publication` 选取对应行情批次的最新已发布结果。预热期仍有日频指标，状态在模型训练截止日后且窗口有效时才产生。 [建表与查询视图](../deploy/hub/features.sql)

工作台可按交易日看快照，或选择起止日期查看这段时间的技术指标。指定无交易观测的日期时页面显示空结果。区间内的摘要和模型解释使用该区间最后一个有观测的交易日。

## 集成环境启动

```bash
docker compose -f docker-compose.hub.yml --profile lineage up --build -d --wait --wait-timeout 600
```

集成工程使用一个 ClickHouse、一个 MySQL 和一个 SeaweedFS。预警台账保留在同一个 MySQL 实例的 `guoyuan_alerts`。SeaweedFS 通过不同桶保留历史原件、回放参数和 Flink 检查点。启动服务 `publish-features` 等待 Kafka、Flink 检查点和预警台账追平，核对特征与状态行数，再归档模型、规则和结果清单并发布批次。首批结果由回放产生。独立演示仍可使用 `docker-compose.stream.yml`。

使用 `--profile lineage` 启动血缘服务。工作台「特征分析」可进入血缘页查看 OpenMetadata 节点。登记基于已发布批次，并读回校验边与字段映射。回放从历史 Parquet 分支写 Kafka，同一 Parquet 也导入 DWD。血缘图分别记录这两条实际路径。 [血缘脚本](../deploy/openmetadata/register_lineage.py)

行情末日行和成交额来源单元格可直接从表中定位。窗口来源根据对应批次与算法版本追查。单资产滚动波动用 20 个有效变动，四指数相关性用 60 个对齐收益观测，流动性以当期成交额相对前 20 个成交额观测计算。逐个输入行的窗口成员和 Flink 自动血缘采集留待后续实现。 [单资产特征](../flink-jobs/src/main/java/org/guoyuan/stream/DailyFeatures.java) · [跨资产特征](../flink-jobs/src/main/java/org/guoyuan/stream/MarketGroups.java)

## 首批验收

使用 v2 历史包和现有冻结参数在独立集成工程全量回放。仓库对账得到 39 个资产、314,269 条单资产日频特征、6,190 条跨资产特征、22,862 条状态、26,017 条模式事件和 223 条 CEP 证据。网关验收对照了 1,365 个历史点，覆盖精确交易日、非交易日空结果、训练预热、预警和研究查询。OpenMetadata 读回校验了 Flink 链路的 17 条血缘边及已登记的字段映射。
