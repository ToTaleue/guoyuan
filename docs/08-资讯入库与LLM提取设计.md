# 08 资讯入库与 LLM 提取设计

新闻、X 帖子、公众号索引和研报摘要共用两张 MySQL 表。原件归档至 SeaweedFS。列表按标的和日期查询，点开详情再读正文。 [看板第一版](02-实施路线图.md#看板第一版)

## `dwd_content_item`

一条资讯占一行。标题、正文和来源信息由导入程序从原件读取，摘要由 LLM 提取。

| 字段 | 建议类型 | 含义 |
| --- | --- | --- |
| `content_id` | BIGINT UNSIGNED | 主键。 |
| `source_type` | VARCHAR(24) | 来源类别，取 `news`、`x_post`、`wechat`、`research_report`。 |
| `source_record_key` | VARCHAR(255) | 来源内稳定键。新闻和 X 用原始 ID，公众号用文章链接的哈希，研报用归档成员路径的哈希。 |
| `source_file_id`、`source_locator` | CHAR(64)、VARCHAR(512) | 用文件 SHA-256 和行号、工作表加行号或归档成员定位原件。 |
| `publisher`、`source_url` | VARCHAR(255)、TEXT | 来源提供的作者、发布方或相关方，以及原文链接，均可空。 |
| `title`、`body` | TEXT、MEDIUMTEXT | 标题和清洗后的正文，按源字段填写。公众号索引的正文为空。 |
| `content_date`、`published_at` | DATE、DATETIME(6) | 来源日期用于日线展示。精确发布时间按 UTC 保存，仅有日期时 `published_at` 为空。 |
| `summary` | TEXT | LLM 生成的正文摘要。仅有标题或尚无提取结果时为空。 |
| `extraction_version` | VARCHAR(64) | 当前成功写入的提取版本，涵盖模型、提示词和输出结构。尚无成功结果时为空。 |

以 `(source_type, source_record_key)` 为唯一键，支持重复导入。

## `dwd_content_asset_impact`

每行记录一篇内容对某个标的的一条陈述。同一篇研报可以对黄金给出利多判断，同时对美元给出利空判断。

| 字段 | 建议类型 | 含义 |
| --- | --- | --- |
| `impact_id`、`content_id` | BIGINT UNSIGNED | 陈述主键和所属资讯 ID，后者关联 `dwd_content_item.content_id`。 |
| `asset_id`、`asset_mention` | BIGINT UNSIGNED、VARCHAR(255) | 资产字典 ID 和原文中的产品名或代码。无法唯一匹配时保留原文，`asset_id` 为空。 |
| `content_date` | DATE | 从所属资讯复制的日期，用于按标的筛选时间范围。源日期更正时同步更新。 |
| `direction` | VARCHAR(16) | `bullish` 利多、`bearish` 利空、`neutral` 明确中性、`unknown` 方向无法判断。 |
| `statement_type` | VARCHAR(16) | `fact` 报道事实、`opinion` 观点、`forecast` 预测或 `mention` 仅提及。 |
| `attribution`、`horizon_text` | VARCHAR(255)、VARCHAR(128) | 陈述归属和原文中的时间范围，如「未来一周」。缺失时为空。 |
| `evidence` | TEXT | 支持标的关联或方向的原文摘录。 |

按 `(asset_id, content_date, content_id)` 建索引，支撑行情页按标的和日期查资讯。按 `content_id` 建索引，供详情和重新提取使用。列表展示时按 `content_id` 归并同一篇文章的多条陈述。

## 提取与更新

对一篇内容的一次提取统一返回 `summary` 和 `impacts[]`。程序校验方向枚举和原文证据，再通过资产字典匹配产品名称或代码。

| 来源 | 提取口径 |
| --- | --- |
| 新闻 | 从标题和正文提取标的及与之相关的事实或判断。原有证券字段可作为匹配线索。 |
| X 帖子 | 结合原创、转发、引用和回复字段判定归属。在舆情聚合时避免把纯转发当作新观点。 |
| 公众号 | 当前赛题数据只有文章索引。提取标题中明确出现的标的并记录标题证据，方向填 `unknown`。 |
| 研报 | 结合观点、事实依据和关键数据分条提取，保留诸如「可能」「下周」的限定。已发生的价格涨跌按报道事实处理，方向依据文中对标的的影响判断填写。 |

资讯可以先入库再提取。提取成功后，在同一事务更新摘要和版本，并替换该篇陈述。校验或写入失败时保留最近一次成功结果，支持重试。
