# 08 资讯入库与 LLM 提取设计

资讯列表从 MySQL 读取标题、发布方、日期、纯文字摘要和标的判断，支持按发布方和已识别的作者筛选。用户点开详情时，服务按对象键从 SeaweedFS 读取该条资讯的正文和配图信息，图片随详情按需加载。正文暂缺或读取失败时，详情仍可展示已有摘要和来源链接。 [看板第一版](02-实施路线图.md#看板第一版)

赛题文件和补抓的公众号页面按原格式归档。清洗后的正文和有序配图清单保存为单篇详情对象，配图原文件单独归档。详情对象包含配图的源 URL、归档键、获取状态、可选 OCR 文本及引用帖归属。打开一篇新闻时可直接定位正文，避免扫描整份 CSV。

## `dwd_content_item`

一条资讯占一行，保存列表展示字段和归档定位。

| 字段 | 建议类型 | 含义 |
| --- | --- | --- |
| `content_id` | BIGINT UNSIGNED | 主键。 |
| `source_type` | VARCHAR(24) | 来源类别，取 `news`、`x_post`、`wechat`、`research_report`。 |
| `source_record_key` | VARCHAR(255) | 同一条资讯重复导入时使用的稳定键。新闻用首列记录 ID，X 用 `tweet_id`，公众号用文章链接的哈希，研报用归档成员路径的哈希。 |
| `source_file_id`、`source_locator` | CHAR(64)、VARCHAR(512) | `source_file_id` 关联 `source_file` 中登记的赛题原件，值为文件 SHA-256。`source_locator` 指向原件中的 CSV 记录号、Excel 工作表和行号，或研报归档成员路径。 |
| `publisher_id` | BIGINT UNSIGNED | 发布方外键，引用 `dim_publisher.publisher_id`，可空。 |
| `author_id` | BIGINT UNSIGNED | 主作者外键，也引用 `dim_publisher.publisher_id`，可空。发布方和作者为同一账号时，两列值相同。可核实的原始署名随详情保存。 |
| `source_url` | TEXT | 原文链接，可空。 |
| `title` | TEXT | 来源标题，可空。 |
| `detail_object_key` | VARCHAR(512) | SeaweedFS 单篇详情对象键。尚无正文或配图可供归档时为空。补抓页面的原件归档键随详情保存。 |
| `content_date`、`published_at` | DATE、DATETIME(6) | 来源日期用于日线展示。精确发布时间按 UTC 保存，仅有日期时 `published_at` 为空。 |
| `summary` | TEXT | LLM 根据正文和可读配图生成的纯文字摘要。仅有标题或链接、尚无提取结果时为空。 |
| `extraction_version` | VARCHAR(64) | 当前成功写入的提取版本，涵盖模型、提示词和输出结构。尚无成功结果时为空。 |

以 `(source_type, source_record_key)` 为唯一键，支持重复导入。按 `(publisher_id, content_date, content_id)` 和 `(author_id, content_date, content_id)` 建索引，支持按发布方或主作者查看资讯。

## `dim_publisher`

一行代表一个来源中可识别的账号、机构或个人。发布方和作者共享这张字典，在资讯中用各自的外键标明角色。

| 字段 | 建议类型 | 含义 |
| --- | --- | --- |
| `publisher_id` | BIGINT UNSIGNED | 主体主键，供资讯的发布方和作者外键引用。 |
| `source_type`、`subject_type` | VARCHAR(24)、VARCHAR(16) | 来源类别与主体类型，主体类型取 `account`、`organization` 或 `person`。 |
| `source_subject_key` | VARCHAR(255) | 来源内主体标识。有原始 ID 时用原始 ID。新闻来源名和匿名研报机构标签在各自来源内使用。 |
| `display_name`、`handle` | VARCHAR(255)、VARCHAR(255) | 展示名与可选账号名，供查找。 |

以 `(source_type, subject_type, source_subject_key)` 为唯一键。跨来源同名主体各自登记。首版对明确可识别的主作者建立索引，身份不明时 `author_id` 留空，多人署名按原文保留在详情。

| 来源 | 发布方和作者的取值 |
| --- | --- |
| 新闻 | CSV 第 4 列来源登记为发布方。原文有明确署名且能确定身份时关联作者。 |
| X 帖子 | 用 `twitter_user_id` 登记发帖账号，用 `author_display_name` 和 `user_name` 展示与查找。发帖账号可同时作为主作者。引用帖观点归属记在相应陈述。 |
| 公众号 | 用文章链接的 `__biz` 标识公众号，本批数据中每个账号对应一个「相关方」名称。文章作者根据明确署名和可核实身份关联。 |
| 研报 | 用文件名中的「机构 A」等匿名标签登记发布机构。 |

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
| `evidence` | TEXT | 支持标的关联或方向的原文摘录。图片证据记录图中文字，图表证据注明可核对的图名、图例、单位或区间。 |
| `evidence_source`、`evidence_image_key` | VARCHAR(16)、VARCHAR(512) | 证据位置取 `title`、`body` 或 `image`。图片证据同时记录 SeaweedFS 对象键。 |

按 `(asset_id, content_date, content_id)` 建索引，支撑行情页按标的和日期查资讯。按 `content_id` 建索引，供详情和重新提取使用。列表展示时按 `content_id` 归并同一篇文章的多条陈述。

## 提取与更新

| 来源 | 正文和配图的取得方式 |
| --- | --- |
| 新闻 | 清洗 CSV 内的 HTML 正文，同时保留 `src`、`data-src` 等属性中的配图地址。原有证券字段可作为匹配线索。 |
| X 帖子 | 直接使用 CSV 中的正文、作者和引用字段，原帖 URL 用于溯源。需要补图时解析短链或查询原帖媒体，只将确认属于原帖或引用帖的图片加入提取。外链页面保留为链接。聚合时按原创、转发、引用和回复判定观点归属。 |
| 公众号 | 先导入 Excel 索引，识别到文章区域后归档页面，提取正文和文内配图。一图流进入图片提取。遇到验证页或暂时取不到内容时，先用已有标题。 |
| 研报 | 直接读取本地 Markdown 摘要，保留观点、事实依据、关键数据和时间限定。 |

优先识别无可用正文的配图和包含图表、表格的配图。文字型海报先做 OCR。图表、表格或 OCR 难以还原版面时，将原图和 OCR 文本一起交给视觉模型。长图可以分段识别，证据仍指向原图。提取结论时保留图中可读的标的、图例、单位和时间范围。读不清的数值或方向留空或填 `unknown`。

对一篇内容的一次提取统一返回 `summary` 和 `impacts[]`。程序校验方向枚举、文本摘录和图片引用，再通过资产字典匹配产品名称或代码。已发生的价格涨跌记为报道事实。仅有标题时，只提取明确提及的标的，方向填 `unknown`。仅有链接时，摘要为空，`impacts` 为空数组。

资讯可以先入库再提取，写入详情对象键前先确认对象已归档。配图下载或识别失败时，已有正文照常提取，图片可单独重试。补齐正文或图片后归档新版详情，再重提取。成功时在同一事务更新详情对象键、摘要和提取版本，并替换该篇陈述。校验或写入失败时保留最近一次成功结果。
