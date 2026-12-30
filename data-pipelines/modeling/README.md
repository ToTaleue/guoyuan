# 任务二 · 日频特征与市场状态

用任务一的行情快照生成日特征、市场状态和候选预警。支持从预计算特征直接重放冻结模型。全程在本地读写文件，正式预警由 [alert-service](../../backend/alert-service/README.md) 负责发布。

按 [市场特征计算口径](../../docs/05-市场特征计算口径.md) 使用简单收益率和未年化日波动率。沿用 Regime Studio 的独立资产聚类、训练期阈值和穿越规则，重新训练模型。旧版对数收益和年化波动的参数不能混用。

## 运行

默认沿用已有冻结模型的输入口径。四指数五因子识别和增强高波动评分可通过 `start.py --signal-profile enhanced` 一起启用。单独训练状态模型可给 `build.py` 加 `--equity-signals`。详见[对照结果与复现步骤](../../docs/20-任务二状态识别与预警对照.md)。

在仓库根目录使用 Python 3.13 和 uv。依赖版本在 [build.py](build.py) 声明。以下示例把本地产物放在 Git 忽略的 `data/` 下，每次构建指定新目录。数据和模型文件请留在获授权的环境内。

### 使用当前主分支的历史交付包

```sh
uv run --python 3.13 --no-project data-pipelines/modeling/build.py --warehouse cleaned-data/warehouse --output data/task2-full
```

`--warehouse` 指向包含 `manifest.json` 的目录。脚本检查三个数据集的清单、文件摘要和行数。日行情按 Wind 代码补单位，保留行情批次号、原件行号与核查标记。`report.json` 记录交付包 ID，`asset_id` 留空。商品期货成交额从指标 Parquet 读取，独立计算流动性。日历只做包校验，未进入状态模型。冻结模型和原始行情的回放输入见[准备回放数据](../replay/README.md)。

### 兼容旧版六资产批次

`--batch-dir` 读取 `market_daily.parquet`、`rejects.jsonl` 和 `manifest.json`，校验批次标识、文件摘要、源文件、单位与行数。v1 的 `asset_id` 是 Wind 代码，输出放在 `wind_code`。尚无数据库内部 ID 时 `asset_id` 留空。

### 兼容旧版清洗 CSV

先用任务一的清洗脚本（实测 `db3c6b0`）产出 `dim_asset.csv`、`market/market_quality.csv` 和 `indicators/` 下的指标目录、观测与质量清单。可直接指定另一份检出生成的文件，无须切换当前分支。

```sh
uv run --python 3.13 --no-project data-pipelines/modeling/build.py --cleaned-dir cleaned-data --market-dir data/目标资产价格变量 --indicators cleaned-data/indicators --output data/task2-full
```

- 以质量清单匹配原始文件名、物理行号、日期和原值。仅剔除 `exclude`，保留 `keep`、`review` 的值与原因。用原件读数保留血缘，避免把清洗副本行号当成原件行号。此路径的 `batch_id` 是字典、质量清单及原件摘要生成的本地快照标识，未登记到 MySQL。
- `--indicators` 可省略。只取有明确定义的商品期货成交额计算流动性代理。其可用时点未知，独立输出。匿名指标与新闻暂不进入状态模型。
- 不补休市日。报告中出现无原始行号的待核对缺日时停止，先核实日历和数据。未接交易所日历，无法发现所有漏数。

### 使用内部资产 ID 或预计算特征

```sh
uv run --python 3.13 --no-project data-pipelines/modeling/build.py --dwd-file data/dwd_asset_daily.parquet --asset-dictionary data/dim_asset.csv --output data/task2-dwd
uv run --python 3.13 --no-project data-pipelines/modeling/build.py --dws-file data/task2-full/dws_asset_daily.parquet --models data/task2-full/models.json --output data/task2-replay
```

- **DWD** 接受按业务键消解过修订的 Parquet 快照，字段为 `asset_id, trade_date, measure, value, source_file_id, source_line, batch_id`。按 UInt64 内部 ID 关联含 `asset_id, wind_code, measure, unit` 的字典。未映射 ID、重复键、单位冲突或非法来源标识会终止构建。UInt64 在 Parquet 中保留整数，在 JSON 报告中用字符串。
- **DWS** 需要 [DAILY 字段表](regime/batch.py) 的完整列，按资产连续分组，组内交易日严格递增。`--models` 复用训练参数，检查特征版本、模型摘要、训练截止日、标的和单位。完整重放需包含训练末尾的历史上下文，以恢复上一状态和连续天数。单条推断可调用 [predict](regime/model.py)。
- 未知 `available_at` 保持空值。单资产窗口所有可用时点已知时取最晚值。计算按业务日做历史回溯，`imported_at` 不充当数据公布时间。不能据此声称盘中已知或完成实时验收。

## 输出及对接

| 产物 | 粒度与关键字段 |
| --- | --- |
| `dws_asset_daily.parquet` | 每个资产、交易日和观测类型一行，含原值、来源、批次、特征版本、有效变化数、窗口状态。价格用 `return_1d`，国债用 `yield_change_1d_bp`。波动、动量和距近期高点的变化按 `change_unit` 分为比例或 bp。另有反转、均线、趋势、突破上下界和方向。 |
| `dws_cn_curve.parquet` | 同日 10Y−1Y、5Y−1Y、30Y−10Y 利差，缺一腿时相应列为空。 |
| `dws_cn_equity.parquet` | 四指数日特征，60 个起止日期相同的收益区间、4×4 相关和协方差矩阵、均值、大小盘相对收益、DIF、EMA50、投票和规则标签。矩阵按行展开，顺序见 `report.json` 的 `cn_equity.order`。 |
| `dws_commodity_liquidity.parquet` | 成交额及相对前 20 次均值的变化，保留工作簿定位。 |
| `ads_market_regime.parquet` | 每个有效留出资产日的状态、连续长度、距离、几何分离度及偏离所属训练簇均值最大的特征和标准化偏差。分离度不表示概率。与候选预警表一起保留输入的 `measure`、`source_available_at`、`available_at`、`sample_count` 和 `window_status`。 |
| `ads_cn_equity_regime.parquet` | 四指数模型状态、版本、三票表决和技术规则。增强版另存跨资产确认结果、原因与版本，保留原投票。 |
| `ads_alert_candidate.parquet` | 仅历史候选，含前值、实际值、阈值、单位及版本。事件 ID 由 Wind 代码、交易日、类型及模型、特征、规则版本确定。修订时按快照替换受影响结果，避免把旧事件追加回来。 |
| `models.json`、`report.json`、`manifest.json` | 冻结模型及画像、逐资产和分期统计、输出摘要与行数。成功后才发布完整目录。 |

输入不含对应资产组时省略相应表。原始值按 Decimal(24,12) 保存，模型使用双精度。第 21 条观测起才有完整 20 次变化。非正价格保留原值，受影响的比值特征置空，正常计算有符号均线和突破。训练不足 60 个完整样本或数据退化时，只生成该资产的特征并记录跳过原因。

## 模型和评估

- 训练样本从 2010-01-01 到 2023-12-31，早期数据可预热窗口。2024 年验证，2025 年起测试。可用 `--train-end`、`--validation-end` 调整两个含当日的截止点。
- 每资产独立建模。剔除近常数列，按固定顺序排除与已选列绝对相关系数 ≥ 0.98 的特征。训练期标准化后用 PCA 保留至少 95% 方差。K-means++ 固定种子 42，10 次初始化，按训练簇原始动量均值从低到高命名。跨资产特征用于展示与对照。
- `--rules` 接受 JSON 覆盖默认值 `{"volatility_multiplier":1,"drawdown_threshold":0.08,"drawdown_threshold_bp":25,"consecutive":2}`。记录状态切换、波动率上穿、距近期高点的变化下穿及低动量状态连续确认。调整规则不改变原始模型状态。
- 只评估高波动上穿信号。观察后续 5 条日变化的样本标准差是否超过训练期 20 日波动的第 95 百分位。结局阈值固定，信号阈值可调。分段末尾不足 5 条或中间有无效窗口的样本不计入分母。零分母输出 `null`。相邻结局窗口重叠，结果用于回溯比较。

## 复验

```sh
uv run --python 3.13 --no-project --with numpy==2.5.5 --with pyarrow==26.0.1 --with tzdata==2026.6 python -m unittest discover -s data-pipelines/modeling -v
```

本地全量历史数据对账使用 Python 3.13.3。测试夹具独立生成，不依赖竞赛数据。

| 输入 | 行情数 | 2024 年起状态 | 候选事件 |
| --- | ---: | ---: | ---: |
| 首批 6 资产 | 35,382 | 3,440 | 536 |
| 清洗后 39 资产 | 314,269 | 22,862 | 5,378 |

两份输入重叠的 6 个资产模型、日特征、状态与事件相符，来源批次和质量标记按各自输入保留。全量复现文档 05 的数值样例、3,816 个四指数有效标签和 407 次切换。2025-01 至 2026-04 的四指数模型投票与规则标签一致 177/320 天。两种历史分类方法均来自价格，不能将一致率用作预测准确率。

全量测试段有 12,806 个可评价资产日，高波动信号命中 27/68，召回 27/1,100，仍有较多漏报。内部 ID 路径用模拟字典和真实数值测试。DWS 路径用本模块产物回读。[交付包测试](../../test/test_warehouse.py)核对原始观测、来源、日期、批次、Windows 长路径及重复输出保护。
