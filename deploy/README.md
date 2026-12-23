# 部署

根目录 `docker-compose.yml` 默认启动历史数据仓库、Nacos、后端微服务、API 网关和 Nginx 前端。`lineage` profile 提供 OpenMetadata 及历史血缘初始化。

[任务二流式联调](../docs/09-任务二流式联调.md)使用独立的 `docker-compose.stream.yml`，通过同一份只读交付包衔接仓库。两套服务各有数据库、凭据和存储卷。请勿在共用的 `.env` 中指定 `COMPOSE_PROJECT_NAME`，可用 `STREAM_PROJECT_NAME` 单独指定回放项目名。

- [初始化](init/README.md) · 准备存储桶、Kafka topic 和数据库结构。
- [OpenMetadata](openmetadata/README.md) · 登记数据资产和历史血缘。

运行顺序和验收要求见[一键启动与验收](../docs/03-确定技术栈.md#一键启动与验收)。

## 结构化历史数据启动

首次准备数据时，将赛题的目标资产价格目录、两个指标工作簿和经济日历工作簿放入 `data/`，从仓库根目录运行打包命令。已有同版交付包时可直接启动。赛题原件和生成包留在本地数据目录。

```sh
uv run --no-project --python 3.13 --with pyarrow==26.0.1 python data-pipelines/ingest/package_history.py
docker compose up --build -d --wait adminer
```

打包命令复用现有清洗流程，生成 `cleaned-data/warehouse/manifest.json`、三份 Parquet、三份字典 CSV、ODS 原件和质量材料。也可用 `GUOYUAN_PACKAGE_DIR` 挂载已生成的同结构包。以上命令仅启动历史数据仓库。Compose 等待三种存储就绪后执行 SQL 和导入，成功后启动 Adminer。全平台启动见[根目录说明](../README.md#一键启动)。

```sh
docker compose exec mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u "$MYSQL_USER" "$MYSQL_DATABASE" -e "SHOW TABLES; SELECT dataset, status FROM ingest_batch ORDER BY dataset;"'
docker compose exec clickhouse sh -c 'clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --database "$CLICKHOUSE_DB" --query "SHOW TABLES"'
docker compose logs import-history
```

在 [Adminer](http://127.0.0.1:18090/) 选择 MySQL，服务器填 `mysql`，用户填 `guoyuan`，库名填 `guoyuan_data`，默认密码为 `guoyuan-local`。ClickHouse 页面可执行 `SHOW TABLES FROM guoyuan_data`。SeaweedFS 的 S3 端点是 `http://127.0.0.1:18333`，默认访问键为 `guoyuan`，密钥为 `guoyuan-local-secret`。所有发布端口绑定在本机地址，可用 `docker-compose.yml` 里的 `GUOYUAN_*` 变量覆盖。

重跑同一个包会复核已完成批次，复用就绪记录。中断后以同一个包重跑，导入任务清理该批次已部分写入的 ClickHouse 数据并重新装载。当前入口装载一个初始快照。需要并排验证另一版数据包时，可使用不同的 Compose 项目名和端口创建一套新卷。

## 从空卷重建

从旧版 `guoyuan` 业务库升级时，当前 Compose 使用新的 MySQL、ClickHouse 和 OpenMetadata 搜索卷。重新启动服务即可用现有交付包装载 `guoyuan_data`，启用 `lineage` 后会重新登记血缘。旧卷保留，可用于回查旧数据。

已有旧路径交付包时，先把 `cleaned-data/warehouse/` 移到其他位置，再运行上面的打包命令。新包使用 `raw/<相对目录>/<文件主名>--<SHA-256>.<扩展名>` 归档原件。

确认新包就位后，在仓库根目录执行以下命令。`down --volumes` 会删除本仓库 MySQL、ClickHouse 和 SeaweedFS 的数据卷。

```sh
docker compose down --volumes --remove-orphans
docker compose up --build -d --wait adminer
```
