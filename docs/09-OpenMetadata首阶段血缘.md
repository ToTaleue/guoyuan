# OpenMetadata 首阶段血缘

**评审稿**　覆盖已入库的日行情、指标观测和经济日历。先在 OpenMetadata 中跑通日行情，再复用同一个初始化任务覆盖另外两组数据。每组验收一条从 DWD 明细回到 ODS 原件的路径。

## 已实现的扩展

三类历史数据均已登记 ODS 原件集合、明细 Parquet、字典 CSV、目标表和 Python 清洗及历史导入作业。清洗产物按批次归档于 SeaweedFS 的 `batches/<batch_id>/products/`，导入作业的成功记录使用 MySQL `ingest_batch` 的真实时间和批次 ID。字段映射从规范化产物的 schema 与导入逻辑生成。行情指标页面可查看原件预览、下载和批次信息。经济日历通过 `dwd_calendar_source` 关联原件工作表与行号。

```mermaid
flowchart LR
    ODS[ODS 原件] -->|Python 清洗| P[Parquet]
    ODS -->|Python 清洗| C[字典 CSV]
    C -->|历史导入| D[MySQL 字典]
    P -->|历史导入| F[ClickHouse 明细]
    D -->|ID 映射| F
```

## 日行情怎么落图

实际的数据处理经过 Python 清洗打包和启动导入。Python 读取原始行情 CSV 和 `代码对照.csv`，产出日行情 Parquet 和字典 CSV。`import-history` 从只读挂载的交付包读取产物，先写入 MySQL 的 `dim_asset`，再将 `wind_code` 映射为 `asset_id`，写入 ClickHouse 的 `dwd_asset_daily`。原件及批次清单归档到 SeaweedFS。 [打包实现](../data-pipelines/ingest/package_history.py) · [导入实现](../deploy/init/import_history.py)

最初的表级关系如下。扩展后的实际血缘见上图。日行情 ODS 节点代表清单中列出的原件集合。边的说明写明经过的清洗、Parquet 导入或字典查找步骤。

```mermaid
flowchart LR
    ODS[SeaweedFS · 日行情 ODS 原件] -->|清洗和导入行情明细| DWD[ClickHouse · dwd_asset_daily]
    ODS -->|清洗和导入代码对照| DIM[MySQL · dim_asset]
    DIM -->|wind_code 映射 asset_id| DWD
```

「用清单和导入台账回填血缘」是把下面三步放进一次性初始化任务。

1. **读清单，确定关系。** 从交付包的 `manifest.json` 找到日行情数据集。`sources[].object_key` 列出 ODS 原件位置，`facts.path` 指向清洗后的 Parquet，`dataset` 和 `dictionary.table` 分别指向明细表和字典表。打包和导入代码提供边的具体含义，例如 `dim_asset` 参与 `asset_id` 查找。 [交付包格式](06-历史批量导入契约.md)
2. **查台账，确认关系对应已入库的数据。** 用清单里的 `package_id` 和 `batch_id` 匹配 `ingest_package`、`ingest_batch`。两者均为 `ready`，且 `ingest_result` 中明细表、字典表和 `source_file` 三个目标都为 `ready` 时，登记这一批。用 `ingest_batch.manifest_key` 记录归档清单位置。 [导入台账定义](../deploy/init/mysql/001_history.sql)
3. **调用 Lineage API，把关系写进 OpenMetadata。** 先按稳定名称登记或查询日行情 ODS 节点、字典表和明细表，取得它们的 OpenMetadata 实体 ID。再用每条边的上游和下游 ID 提交血缘关系，最后读回目标表的血缘图，核对预期的边。 [OpenMetadata Lineage API](https://docs.open-metadata.org/v2.1.x/api-reference/lineage)

查看具体一条日行情时，从 `dwd_asset_daily` 取 `batch_id`、`source_file_id` 和 `source_line`。打开该批归档清单，按 `source_file_id` 匹配来源的 SHA-256，取清单里的完整 `object_key`，打开原始 CSV 定位 `source_line` 行。 [原件索引与归档路径](06-历史批量导入契约.md#ods-原件对象键) · [日行情字段](04-表格名.md#dwd_asset_daily-日行情)

## 本阶段覆盖与回查方式

| ODS 来源 | ClickHouse 明细 | MySQL 字典 | 样例回查 |
| --- | --- | --- | --- |
| 行情 CSV 和代码对照 | `dwd_asset_daily` | `dim_asset` | 按 `batch_id`、`source_file_id` 找到原始 CSV，用 `source_line` 定位物理行。 |
| 指标工作簿 | `dwd_indicator_value` | `dim_indicator` | 按 `batch_id`、`source_file_id` 找到原始工作簿，用 `source_sheet`、`source_row`、`source_column` 定位单元格。 |
| 经济日历工作簿 | `dwd_calendar_release` | `dim_indicator_definition` | 按 `batch_id` 和 `release_id` 查询 `dwd_calendar_source`，定位原文件、工作表和行号。历史导入从同版交付包的 Parquet 补齐定位表。 |

## 实施与验收

| 步骤 | 实施 | 验收 |
| --- | --- | --- |
| 1. 部署 | 在根 Compose 增加 `lineage` profile，沿用 OpenMetadata `2.1.1` 和 Elasticsearch `9.3.0` 基线。优先验证复用现有 MySQL 实例，为 OpenMetadata 配置独立库、账号和迁移。 | `lineage` profile 在已有仓库卷上可启动，迁移执行成功，UI 和 API 可用。默认 Compose 可独立完成历史导入。 |
| 2. 验证日行情 | 在 `deploy/openmetadata/` 编写一次性初始化任务，等 OpenMetadata 和历史导入就绪后执行。先验证当前版本能登记 SeaweedFS 原件集合并连接到表资产，再登记日行情的三条边。 | 从 `dwd_asset_daily` 页面看到原件来源和字典关系。抽一条行情定位到原始 CSV 行。 |
| 3. 扩展并复验 | 用同一任务覆盖指标观测和经济日历。按数据集聚合 ODS 原件，用清单中的完整对象键界定集合。 | 三张明细表各自能定位正确的 ODS 来源和 MySQL 字典。每组抽查一条记录。重复初始化后，实体与边一致。 |

部署版本和后续事件接入沿用项目技术栈。首阶段建议用 Lineage API 回填已就绪的历史批次，后续在 Python 清洗、Java 入库等作业执行时，再通过 OpenLineage 记录运行事件。两种方式沿用同一套资产命名。 [技术栈与血缘方案](03-确定技术栈.md#数据血缘)

## 实现核对项

- 初始化任务只读挂载同一份交付包，读取对应 MySQL 台账。批次或目标缺失时，输出数据集、`batch_id` 和未就绪的目标，便于定位后重跑。
- 用数据集和所属服务生成稳定的资产名称，`batch_id` 和原件清单路径作为回查信息。同一对实体使用同一条边。模拟一次写边中断，确认重跑可补齐关系。对写入后的图按上下游实体和方向逐条核对。
- 用现有包确认经济日历的回查过程。启动导入时 Parquet 来自挂载目录，批次清单在 SeaweedFS 归档，回查时按清单路径在同版包中读取 Parquet。 [启动导入与归档](06-历史批量导入契约.md)
