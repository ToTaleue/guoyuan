# 资讯数据清洗与提取

确定性清洗在本地执行。模型 API 每次接收一篇资讯的标题、正文、引用帖及已归档的图片文字，返回摘要和带原文证据的标的陈述。每次请求独立构造。 [设计](../../../docs/08-资讯入库与LLM提取设计.md)

## 本地清洗

在仓库根目录用 Python 3.11 或更高版本运行。脚本复用现有工作簿读取及原件归档键规则，无需安装依赖。先抽样，再去掉 `--limit` 跑全量并指定新的输出目录。

```sh
rtk proxy python3.11 data-pipelines/cleaning/资讯数据/clean_content.py \
  --limit 20 --output cleaned-data/content-sample
```

可用 `--source` 选择来源，支持重复传入。输入默认来自 `data/`，可通过 `--data-root` 指定其他目录。

| 来源 | 默认输入 | 正文与溯源 |
| --- | --- | --- |
| `news` | `新闻/无标题.csv` 或 `新闻.csv` | 清洗 HTML，保留段落、表格文字、配图候选 URL 和证券线索。CSV 按记录号定位。 |
| `x_post` | `科技.csv` | 保留帖子文本及独立的引用帖字段，帖子和账号 ID 沿用字符串。按 CSV 记录号定位。 |
| `wechat` | `公众号.xlsx` | 保留标题、链接、发布方和工作表行号。正文在后续补齐。 |
| `research_report` | `全球资金信息摘要/` 下的 Markdown | 保留原始 Markdown，按文件名取日期、机构和标题，按相对路径定位。 |

`content.jsonl` 包含清洗记录及原件定位。`rejected.jsonl` 记录拒收和重复键。`quality.json` 按来源统计接受、拒收、重复、缺正文和有配图的条数。精确发布时间缺少已确认口径时留空。清洗阶段生成归档定位字段供后续入库使用。

## 新闻默认本地处理

`route_news.py` 使用原文摘录、现有资产字典及证据定位生成可入库结果，模型费用为零。短讯、行情模板和一般新闻均使用该链路。关联资产记录为 `mention + unknown`，保留原文供检索。超过 500 字且符合目标资产或宏观主题条件的非模板新闻单独输出增强候选。付费新闻提取需要显式传入 `--allow-paid-news`，使用前先检查候选数量及费用。 [试批命令](../../ingest/README.md#资讯提取与入库试批)

## 模型提取

首版使用已固定的 V3.1 提取规则及结构版本 4。批次内沿用同一模型和提示词版本，使用状态库续跑。当前首版只使用已有模型样本，普通资讯沿用基础入库。历史模型实验与异常处置见 [08 设计文档](../../../docs/08-资讯入库与LLM提取设计.md#首版定稿v31)。

在仓库根目录的 `.env` 中设置 `GUOYUAN_LLM_BASE_URL`、`GUOYUAN_LLM_MODEL` 和 `GUOYUAN_LLM_API_KEY`。DeepSeek 官方接口可用 `https://api.deepseek.com` 作为 Base URL，脚本会追加 `/chat/completions` 并请求 JSON 模式。下面的命令用 `uv` 将 `.env` 加载到脚本进程。已在 shell 导出变量时，也可以直接用 `python3.11` 运行脚本。

```sh
rtk proxy uv run --no-project --python 3.11 --env-file .env -- \
  python data-pipelines/cleaning/资讯数据/extract_content.py \
  cleaned-data/content-sample/content.jsonl \
  --source research_report --limit 10 \
  --state cleaned-data/content-sample/extraction.sqlite
```

`--limit` 控制本次最多尝试的资讯数。模型请求遇到限流、超时或服务端错误时会有限重试。共享提示词与来源专项指令共同生成摘要、上下文状态及标的陈述。脚本校验证据摘录及枚举，并保存原文字符范围，在 SQLite 记录提取结果、`dropped_impacts`、API `usage` 和失败原因。V3 增加 `source_coverage`、`quality_issues`、`normalized_impacts`，用于追踪素材缺失、超长摘要、证据语义待复核及枚举规范化。`flagged` 统计含上述告警或规范化的文档数。输出 `partial` 计数为至少丢弃一条陈述且仍有有效陈述的文档数，发布前需检查这些产物。使用同一个状态文件重跑会跳过同一输入和提取版本的成功结果。每个状态文件用一个进程处理。

首批可选研报抽样检查。只有标题或链接的记录交给基础索引处理。超出 `--max-chars` 的资讯计入 `too_long`，可按模型上下文预算调整阈值。图片须先完成归档和识别，提供 `object_key` 和带 `region_id`、`text` 的 `regions[]`，或旧版 `ocr_text` / `image_description` 后可加入提取。后续入库时通过资产字典将 `asset_mention` 映射为 `asset_id`。

## V3.1 媒体预处理和复核候选

使用 Pillow 选择代表性动画帧，结果目录保留帧索引、图片和 `assessment.json`。

```sh
rtk proxy uv run --no-project --python 3.11 --with pillow --env-file .env -- \
  python data-pipelines/cleaning/资讯数据/prepare_image.py local.gif --output cleaned-data/content-image-sample --title '来源标题'
```

生成条件复核候选时使用单一提取版本的 SQLite 状态库。候选队列保留提取任务键及原因，供后续复核作业消费。

```sh
rtk proxy python3.11 data-pipelines/cleaning/资讯数据/plan_review.py \
  cleaned-data/content-sample/content.jsonl --state cleaned-data/content-sample/extraction.sqlite \
  --output cleaned-data/content-sample/review-queue.jsonl
```
