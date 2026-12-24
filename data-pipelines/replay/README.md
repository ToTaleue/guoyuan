# 准备历史回放输入

[prepare.py](prepare.py) 从任务一交付包读取行情，复用已核验的批次号、Wind 代码、指标口径、业务日期和原件行号。输出按日期、代码排序的原始观测，供 Kafka 发布器回放。此步骤不依赖在线服务。

## 使用历史交付包

在仓库根目录执行。第一条命令生成[日频特征与冻结模型](../modeling/README.md)，已有同批次模型时可跳过。两个输出目录均须是新目录。

```sh
uv run --python 3.13 --no-project data-pipelines/modeling/build.py --warehouse cleaned-data/warehouse --output data/task2-full
uv run --python 3.13 --no-project data-pipelines/replay/prepare.py --warehouse cleaned-data/warehouse --models data/task2-full/models.json --output data/task2-feed
```

- `observations.ndjson` 每行一条资产原始观测，保留业务日期、单位、来源、资产行情批次及可核实的可用时间。`indicators.ndjson` 保存独立的市场指标观测，当前包含 `commodity_futures_turnover`。成交额没有资产代码，保留自身的观测日期、指标批次和来源位置。缺少来源时间时为 `null`。两个文件按业务日期合并后再发送到流式入口。
- `input.json` 记录输入摘要、批次和行数。提供 `--models` 时，按模型摘要将冻结参数写入 `models/<model_version>.json`。未提供时仅回放行情。
- `--dwd-file` 读取含数值资产 ID 的已入库快照，需配合 `--dictionary` 指定导出的资产字典。`--daily-file` 从日特征文件中仅取原始输入。每次只处理一个行情批次。

## 复验

```sh
uv run --no-project --python 3.13 --with pyarrow==26.0.1 --with numpy==2.5.5 --with tzdata==2026.6 python -m unittest discover -s test -p test_warehouse.py
```

测试在临时目录生成小样本，检查来源与版本、长路径下的模型文件、重复输出保护和损坏输入拒绝。
