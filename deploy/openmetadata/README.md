# OpenMetadata 历史血缘

从仓库根目录启动。使用与历史导入相同的交付包，默认路径为 `cleaned-data/warehouse`。

```sh
docker compose --profile lineage up --build -d openmetadata-server
# 配置管理员或令牌后执行
docker compose --profile lineage up --build -d
docker compose --profile lineage logs lineage-init
```

打开 [OpenMetadata](http://127.0.0.1:8585/)，首次启动按控制台提示初始化或轮换管理员口令，管理员邮箱默认 `admin@open-metadata.org`。在目录中搜索以下表名，打开 **Lineage** 标签。需要查看 ODS 原件时，打开上游 ODS 节点的详情，描述中列有归档清单及原件对象键。

| ClickHouse 明细 | MySQL 字典 | ODS 原件 |
| --- | --- | --- |
| [dwd_asset_daily](http://127.0.0.1:8585/table/guoyuan_clickhouse.default.guoyuan_data.dwd_asset_daily/lineage) | `dim_asset` | 日行情 CSV 和代码对照 |
| [dwd_indicator_value](http://127.0.0.1:8585/table/guoyuan_clickhouse.default.guoyuan_data.dwd_indicator_value/lineage) | `dim_indicator` | 指标观测工作簿 |
| [dwd_calendar_release](http://127.0.0.1:8585/table/guoyuan_clickhouse.default.guoyuan_data.dwd_calendar_release/lineage) | `dim_indicator_definition` | 经济日历工作簿 |

每张明细表对应五条边。ODS 原件经 Python 清洗连接归档的明细 Parquet 和字典 CSV，再由历史导入作业写入两库，字典连接明细。打开产物与数据表间的血缘边可查看字段映射，导入作业可查看已就绪批次的执行记录。定位具体记录见[原件回查示例](../../docs/09-OpenMetadata首阶段血缘.md#本阶段覆盖与回查方式)。

## 重跑和配置

```sh
docker compose run --rm --no-deps import-history
docker compose --profile lineage run --rm --no-deps lineage-init
```

重跑复用现有资产，逐组读回并确认五条预期关系、字段映射和导入执行记录。初始化任务要求交付包及全部相关导入目标已经就绪。

OpenMetadata 使用现有 MySQL 中独立的 `openmetadata_db` 和账号。首次建库须通过 `.env` 中的 `GUOYUAN_OPENMETADATA_DB_PASSWORD` 设置密码，已有账号继续沿用建库时的密码。Elasticsearch 使用独立卷，OpenMetadata 的 HTTP 端口绑定到本机，由 `GUOYUAN_OPENMETADATA_PORT` 覆盖。初始化任务支持通过 `GUOYUAN_OPENMETADATA_ADMIN_EMAIL` 和 `GUOYUAN_OPENMETADATA_ADMIN_PASSWORD` 使用已配置的账号，或通过 `GUOYUAN_OPENMETADATA_TOKEN` 使用已有授权令牌。

本机验收时镜像仓库返回 502，使用已校验 SHA-256 的 OpenMetadata 2.1.1 官方发行包构建了本地镜像。重启同一套本地服务时可继续指定该镜像。

```sh
GUOYUAN_OPENMETADATA_IMAGE=guoyuan-openmetadata-server:2.1.1-local docker compose --profile lineage up --build -d
```

首次启用血缘时先启动 `openmetadata-server`（`docker compose --profile lineage up -d openmetadata-server`），在本机控制台初始化或轮换管理员密码，再将实际密码配置为 `GUOYUAN_OPENMETADATA_ADMIN_PASSWORD`，也可使用已授权的 `GUOYUAN_OPENMETADATA_TOKEN`。然后执行 `docker compose --profile lineage up -d` 登记血缘。
