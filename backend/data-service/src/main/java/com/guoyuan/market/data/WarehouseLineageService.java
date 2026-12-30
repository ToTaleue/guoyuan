package com.guoyuan.market.data;

import java.io.InputStream;
import java.sql.Timestamp;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClientException;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class WarehouseLineageService {
    static final String CLICKHOUSE_PREFIX = "guoyuan_clickhouse.default.guoyuan_data.";
    static final String MYSQL_DATA_PREFIX = "guoyuan_mysql.default.guoyuan_data.";
    static final String MYSQL_ALERTS_PREFIX = "guoyuan_mysql.default.guoyuan_alerts.";
    static final String SEAWEED_PREFIX = "guoyuan_seaweedfs.guoyuan-ods.";
    static final String KAFKA_PREFIX = "guoyuan_kafka.";

    static final Set<String> ALLOWED_TABLES = Set.of(
            "dwd_asset_daily",
            "dwd_indicator_value",
            "dwd_calendar_release",
            "dws_asset_daily_feature",
            "dws_market_daily_feature",
            "ads_asset_daily_regime",
            "ads_asset_pattern_event",
            "ads_asset_pattern_evidence",
            "audit_flink_late_observation"
    );
    static final Set<String> ALLOWED_ENTITY_TYPES = Set.of("table", "container", "topic", "pipeline");
    private static final int UPSTREAM_DEPTH = 3;
    private static final int DOWNSTREAM_DEPTH = 3;

    private static final Map<String, HistorySpec> HISTORY_SPECS = Map.of(
            "dwd_asset_daily", new HistorySpec(
                    "dwd_asset_daily", "日行情 ODS 原件", "dim_asset",
                    "wind_code", "asset_id",
                    List.of("asset_class", "name", "measure", "unit", "calendar", "start_date", "end_date", "row_count", "note"),
                    List.of(
                            new ColumnInfo("wind_code", "STRING", "String", null),
                            new ColumnInfo("trade_date", "DATE", "Date32", null),
                            new ColumnInfo("measure", "STRING", "String", null),
                            new ColumnInfo("value", "DECIMAL", "Decimal(24, 12)", null),
                            new ColumnInfo("source_file_id", "STRING", "String", null),
                            new ColumnInfo("source_line", "INT", "UInt32", null)
                    )),
            "dwd_indicator_value", new HistorySpec(
                    "dwd_indicator_value", "指标观测 ODS 原件", "dim_indicator",
                    "indicator_code", "indicator_id",
                    List.of("name", "frequency", "unit", "note"),
                    List.of(
                            new ColumnInfo("indicator_code", "STRING", "String", null),
                            new ColumnInfo("observation_date", "DATE", "Date32", null),
                            new ColumnInfo("value", "DECIMAL", "Decimal(24, 12)", null),
                            new ColumnInfo("source_file_id", "STRING", "String", null),
                            new ColumnInfo("source_sheet", "STRING", "String", null),
                            new ColumnInfo("source_row", "INT", "UInt32", null),
                            new ColumnInfo("source_column", "STRING", "String", null)
                    )),
            "dwd_calendar_release", new HistorySpec(
                    "dwd_calendar_release", "经济日历 ODS 原件", "dim_indicator_definition",
                    "series_code", "series_id",
                    List.of("category", "indicator_group", "name", "region_code", "value_kind", "subject",
                            "source_name", "frequency", "measure_type", "period_basis", "seasonal_adjustment", "unit", "vote_options"),
                    List.of(
                            new ColumnInfo("release_id", "STRING", "String", null),
                            new ColumnInfo("series_code", "STRING", "String", null),
                            new ColumnInfo("raw_name", "STRING", "String", null),
                            new ColumnInfo("release_date", "DATE", "Date32", null),
                            new ColumnInfo("release_time", "STRING", "String", null),
                            new ColumnInfo("region_code", "INT", "UInt32", null),
                            new ColumnInfo("former_value", "DECIMAL", "Decimal(24, 12)", null),
                            new ColumnInfo("former_status", "STRING", "String", null),
                            new ColumnInfo("former_detail", "STRING", "String", null),
                            new ColumnInfo("forecast_value", "DECIMAL", "Decimal(24, 12)", null),
                            new ColumnInfo("forecast_status", "STRING", "String", null),
                            new ColumnInfo("forecast_detail", "STRING", "String", null),
                            new ColumnInfo("actual_value", "DECIMAL", "Decimal(24, 12)", null),
                            new ColumnInfo("actual_status", "STRING", "String", null),
                            new ColumnInfo("actual_detail", "STRING", "String", null),
                            new ColumnInfo("source_file_id", "STRING", "String", null),
                            new ColumnInfo("source_sheet", "STRING", "String", null),
                            new ColumnInfo("source_row", "INT", "UInt32", null)
                    ))
    );

    private static final Map<String, String> LOGICAL_TYPES = Map.ofEntries(
            Map.entry("UInt64", "BIGINT"),
            Map.entry("UInt32", "INT"),
            Map.entry("UInt8", "TINYINT"),
            Map.entry("Int8", "TINYINT"),
            Map.entry("Int64", "BIGINT"),
            Map.entry("Date32", "DATE"),
            Map.entry("DateTime64", "DATETIME"),
            Map.entry("Float64", "DOUBLE"),
            Map.entry("Bool", "BOOLEAN"),
            Map.entry("Array", "ARRAY"),
            Map.entry("String", "STRING"),
            Map.entry("FixedString", "STRING"),
            Map.entry("Decimal", "DECIMAL"),
            Map.entry("Tuple", "TUPLE"),
            Map.entry("bigint", "BIGINT"),
            Map.entry("char", "CHAR"),
            Map.entry("varchar", "VARCHAR"),
            Map.entry("date", "DATE"),
            Map.entry("int", "INT"),
            Map.entry("text", "TEXT"),
            Map.entry("datetime", "DATETIME"),
            Map.entry("timestamp", "TIMESTAMP"),
            Map.entry("json", "JSON")
    );

    private static final List<ColumnInfo> RISK_DAILY_COLUMNS = List.of(
            new ColumnInfo("rule_version", "CHAR", "char(64)", null),
            new ColumnInfo("batch_id", "CHAR", "char(64)", null),
            new ColumnInfo("wind_code", "VARCHAR", "varchar(48)", null),
            new ColumnInfo("measure", "VARCHAR", "varchar(8)", null),
            new ColumnInfo("trade_date", "DATE", "date", null),
            new ColumnInfo("input_sha", "CHAR", "char(64)", null),
            new ColumnInfo("result", "JSON", "json", null)
    );

    private static final List<ColumnInfo> ALERT_EVENT_COLUMNS = List.of(
            new ColumnInfo("seq", "BIGINT", "bigint", null),
            new ColumnInfo("event_id", "CHAR", "char(64)", null),
            new ColumnInfo("rule_version", "CHAR", "char(64)", null),
            new ColumnInfo("batch_id", "CHAR", "char(64)", null),
            new ColumnInfo("wind_code", "VARCHAR", "varchar(48)", null),
            new ColumnInfo("measure", "VARCHAR", "varchar(8)", null),
            new ColumnInfo("trade_date", "DATE", "date", null),
            new ColumnInfo("payload", "JSON", "json", null),
            new ColumnInfo("created_at", "TIMESTAMP", "timestamp(3)", null),
            new ColumnInfo("published_at", "TIMESTAMP", "timestamp(3)", null)
    );

    private final JdbcClient mysql;
    private final WarehouseQuery warehouse;
    private final S3Client archive;
    private final ObjectMapper json;

    private final Cache<String, CatalogSnapshot> snapshotCache = Caffeine.newBuilder()
            .expireAfterWrite(Duration.ofSeconds(60))
            .maximumSize(2)
            .build();

    WarehouseLineageService(JdbcClient mysql, WarehouseQuery warehouse, S3Client archive, ObjectMapper json) {
        this.mysql = mysql;
        this.warehouse = warehouse;
        this.archive = archive;
        this.json = json;
    }

    Status status() {
        CatalogSnapshot snapshot = snapshot(false);
        return new Status(true, "warehouse", snapshot.historyReadyCount(), snapshot.featureResultId() != null, null);
    }

    LineageGraph tableLineage(String table, boolean refresh) {
        if (!ALLOWED_TABLES.contains(table)) {
            throw new IllegalArgumentException("Unsupported lineage table: " + table);
        }
        CatalogSnapshot snapshot = snapshot(refresh);
        String rootId = CLICKHOUSE_PREFIX + table;
        if (!snapshot.nodes().containsKey(rootId)) {
            throw new IllegalArgumentException("Lineage metadata not found for table: " + table);
        }
        return sliceSubgraph(table, rootId, snapshot);
    }

    EntityDetail entityDetail(String type, String fqn, boolean refresh) {
        if (!ALLOWED_ENTITY_TYPES.contains(type)) {
            throw new IllegalArgumentException("Unsupported entity type: " + type);
        }
        if (!StringUtils.hasText(fqn) || !fqn.startsWith("guoyuan_")) {
            throw new IllegalArgumentException("Unsupported entity FQN");
        }
        CatalogSnapshot snapshot = snapshot(refresh);
        EntityDetail detail = snapshot.details().get(fqn);
        if (detail == null) {
            throw new IllegalArgumentException("Unknown lineage entity: " + fqn);
        }
        return detail;
    }

    private CatalogSnapshot snapshot(boolean refresh) {
        if (refresh) {
            snapshotCache.invalidateAll();
        } else {
            CatalogSnapshot cached = snapshotCache.getIfPresent("current");
            if (cached != null) {
                return cached;
            }
        }
        CatalogSnapshot built = buildSnapshot();
        snapshotCache.put("current", built);
        return built;
    }

    private CatalogSnapshot buildSnapshot() {
        Map<String, LineageNode> nodes = new LinkedHashMap<>();
        Map<String, EntityDetail> details = new LinkedHashMap<>();
        List<LineageEdge> edges = new ArrayList<>();
        Set<String> seenEdges = new LinkedHashSet<>();

        int historyReadyCount = 0;
        Map<String, String> parquetFqns = new LinkedHashMap<>();
        Map<String, String> dimFqns = new LinkedHashMap<>();

        for (String table : List.of("dwd_asset_daily", "dwd_indicator_value", "dwd_calendar_release")) {
            HistorySpec spec = HISTORY_SPECS.get(table);
            Optional<BatchMeta> batchOpt = loadReadyBatch(table);
            if (batchOpt.isPresent()) {
                historyReadyCount++;
            }
            BatchMeta batch = batchOpt.orElse(null);
            Map<String, Long> rowCounts = batch == null ? Map.of() : loadRowCounts(batch.batchId());
            Optional<ManifestMeta> manifestOpt = batch == null ? Optional.empty() : loadManifest(batch.manifestKey());
            ManifestMeta manifest = manifestOpt.orElse(null);

            List<ColumnInfo> factColumns = loadClickhouseColumns(table);
            List<ColumnInfo> dimColumns = loadMysqlColumns(spec.dimensionTable());

            String odsName = table.substring("dwd_".length());
            String odsFqn = SEAWEED_PREFIX + odsName;
            String parquetName = table + "_parquet";
            String parquetFqn = SEAWEED_PREFIX + parquetName;
            String csvName = table + "_csv";
            String csvFqn = SEAWEED_PREFIX + csvName;
            String dimFqn = MYSQL_DATA_PREFIX + spec.dimensionTable();
            String factFqn = CLICKHOUSE_PREFIX + table;

            parquetFqns.put(table, parquetFqn);
            dimFqns.put(table, dimFqn);

            String batchId = batch == null ? null : batch.batchId();
            String manifestPath = batch == null ? null : "s3://" + ArchiveStorage.BUCKET + "/" + batch.manifestKey();
            long sourceCount = manifest != null
                    ? manifest.sourceKeys().size()
                    : rowCounts.getOrDefault("source_file", 0L);

            StringBuilder odsDesc = new StringBuilder();
            if (batchId != null) {
                odsDesc.append("批次 `").append(batchId).append("`\n\n");
            }
            if (manifestPath != null) {
                odsDesc.append("批次清单 `").append(manifestPath).append("`\n\n");
            }
            if (manifest != null && !manifest.sourceKeys().isEmpty()) {
                odsDesc.append("ODS 原件对象键\n\n");
                for (String key : manifest.sourceKeys()) {
                    odsDesc.append("- `").append(key).append("`\n");
                }
            }

            addEntity(nodes, details, new EntityDetail(
                    odsFqn, "container", odsName, spec.odsDisplayName(), odsFqn,
                    "SeaweedFS", trimOrNull(odsDesc.toString()), manifestPath,
                    null, sourceCount > 0 ? sourceCount : null, List.of(), null, null, List.of()
            ));

            String parquetDisplay = manifest != null && StringUtils.hasText(manifest.facts().fileName())
                    ? manifest.facts().fileName() : table + ".parquet";
            String parquetFullPath = batchId != null
                    ? "s3://" + ArchiveStorage.BUCKET + "/batches/" + batchId + "/products/" + parquetDisplay
                    : null;
            Long parquetRows = manifest != null ? manifest.facts().rows() : rowCounts.get(table);
            Long parquetBytes = manifest != null ? manifest.facts().bytes() : null;
            String parquetDesc = buildArtifactDescription(batchId, manifest != null ? manifest.facts().sha256() : null, parquetRows);
            addEntity(nodes, details, new EntityDetail(
                    parquetFqn, "container", parquetName, parquetDisplay, parquetFqn,
                    "SeaweedFS", parquetDesc, parquetFullPath,
                    parquetBytes, 1L, List.of("parquet"), null, parquetRows, spec.parquetColumns()
            ));

            String csvDisplay = manifest != null && StringUtils.hasText(manifest.dictionary().fileName())
                    ? manifest.dictionary().fileName() : spec.dimensionTable() + ".csv";
            String csvFullPath = batchId != null
                    ? "s3://" + ArchiveStorage.BUCKET + "/batches/" + batchId + "/products/" + csvDisplay
                    : null;
            Long csvRows = manifest != null ? manifest.dictionary().rows() : rowCounts.get(spec.dimensionTable());
            Long csvBytes = manifest != null ? manifest.dictionary().bytes() : null;
            String csvDesc = buildArtifactDescription(batchId, manifest != null ? manifest.dictionary().sha256() : null, csvRows);
            Set<String> dictAllowed = new LinkedHashSet<>();
            dictAllowed.add(spec.businessCode());
            dictAllowed.addAll(spec.dictionaryFields());
            List<ColumnInfo> csvColumns = dimColumns.stream()
                    .filter(col -> dictAllowed.contains(col.name()))
                    .toList();
            addEntity(nodes, details, new EntityDetail(
                    csvFqn, "container", csvName, csvDisplay, csvFqn,
                    "SeaweedFS", csvDesc, csvFullPath,
                    csvBytes, 1L, List.of("csv"), null, csvRows, csvColumns
            ));

            Long dimRows = rowCounts.get(spec.dimensionTable());
            addEntity(nodes, details, new EntityDetail(
                    dimFqn, "table", spec.dimensionTable(), spec.dimensionTable(), dimFqn,
                    "MySQL", batchId != null ? "批次 `" + batchId + "` · MySQL 业务字典表" : "MySQL 业务字典表",
                    null, null, null, List.of(), null, dimRows, dimColumns
            ));

            Long factRows = rowCounts.get(table);
            addEntity(nodes, details, new EntityDetail(
                    factFqn, "table", table, table, factFqn,
                    "ClickHouse", batchId != null ? "批次 `" + batchId + "` · ClickHouse DWD 明细表" : "ClickHouse DWD 明细表",
                    null, null, null, List.of(), null, factRows, factColumns
            ));

            PipelineRun ingestRun = batch == null ? null : new PipelineRun(
                    batch.batchId(),
                    "Successful",
                    batch.createdAt(),
                    batch.readyAt(),
                    factRows
            );
            PipelineRef cleanPipeline = new PipelineRef(
                    "guoyuan_history.clean_" + table,
                    "clean_" + table,
                    spec.odsDisplayName() + " · Python 清洗",
                    "guoyuan_history.clean_" + table,
                    "历史清洗打包 `data-pipelines/ingest/package_history.py`" + (batchId != null ? " · 批次 `" + batchId + "`" : "")
                            + (parquetRows != null ? " · " + parquetRows + " 条明细" : ""),
                    null
            );
            PipelineRef importPipeline = new PipelineRef(
                    "guoyuan_history.import_" + table,
                    "import_" + table,
                    spec.odsDisplayName() + " · 历史导入",
                    "guoyuan_history.import_" + table,
                    "`deploy/init/import_history.py`" + (batchId != null ? " · 批次 `" + batchId + "`" : "")
                            + (batch != null ? " · 清单 `" + batch.manifestKey() + "`" : "")
                            + (factRows != null ? " · " + factRows + " 条明细" : ""),
                    ingestRun
            );

            addEdge(edges, seenEdges, odsFqn, parquetFqn, "Python 清洗生成明细 Parquet。", cleanPipeline, List.of());
            addEdge(edges, seenEdges, odsFqn, csvFqn, "Python 清洗生成字典 CSV。", cleanPipeline, List.of());

            List<ColumnMapping> factMappings = buildFactMappings(parquetFqn, factFqn, spec, factColumns);
            addEdge(edges, seenEdges, parquetFqn, factFqn, "历史导入任务写入明细。", importPipeline, factMappings);

            List<ColumnMapping> dictMappings = csvColumns.stream()
                    .map(col -> new ColumnMapping(
                            List.of(csvFqn + "." + col.name()),
                            dimFqn + "." + col.name(),
                            "导入字典"
                    ))
                    .toList();
            addEdge(edges, seenEdges, csvFqn, dimFqn, "历史导入任务写入字典。", importPipeline, dictMappings);

            addEdge(edges, seenEdges, dimFqn, factFqn,
                    "历史导入任务通过字典将 `" + spec.businessCode() + "` 映射为 `" + spec.idColumn() + "`。",
                    importPipeline,
                    List.of(new ColumnMapping(
                            List.of(dimFqn + "." + spec.idColumn()),
                            factFqn + "." + spec.idColumn(),
                            "字典 ID 查找"
                    )));
        }

        // Flink feature & alert lineage subgraph
        FeaturePublication featurePub = loadLatestFeatureResult().orElse(null);
        FeatureIdentity featureIdentity = featurePub == null ? null : loadFeatureIdentity(featurePub.manifestKey()).orElse(null);
        String resultId = featurePub == null ? null : featurePub.resultBatchId();
        String featureDesc = resultId != null
                ? "结果批次 `" + resultId + "` · 清单 `s3://" + ArchiveStorage.BUCKET + "/" + featurePub.manifestKey() + "`"
                : "Flink 实时特征与市场状态链路";

        List<String> featureTables = List.of(
                "dws_asset_daily_feature",
                "dws_market_daily_feature",
                "ads_asset_daily_regime",
                "ads_asset_pattern_event",
                "ads_asset_pattern_evidence",
                "audit_flink_late_observation"
        );
        for (String table : featureTables) {
            String fqn = CLICKHOUSE_PREFIX + table;
            List<ColumnInfo> cols = loadClickhouseColumns(table);
            Long rows = loadClickhouseTableRows(table);
            addEntity(nodes, details, new EntityDetail(
                    fqn, "table", table, table, fqn,
                    "ClickHouse", featureDesc, null, null, null, List.of(), null, rows, cols
            ));
        }

        String replayTopicFqn = KAFKA_PREFIX + "\"guoyuan.market.replay.v1\"";
        String vectorTopicFqn = KAFKA_PREFIX + "\"guoyuan.risk.features.v1\"";
        addEntity(nodes, details, new EntityDetail(
                replayTopicFqn, "topic", "guoyuan.market.replay.v1", "guoyuan.market.replay.v1", replayTopicFqn,
                "Kafka", "历史行情与商品成交额回放主题（按交易日及日终封口消息发布）。",
                null, null, null, List.of(), 1, null, List.of()
        ));
        addEntity(nodes, details, new EntityDetail(
                vectorTopicFqn, "topic", "guoyuan.risk.features.v1", "guoyuan.risk.features.v1", vectorTopicFqn,
                "Kafka", "Flink 滚动窗口输出的高波动风险特征向量主题。",
                null, null, null, List.of(), 1, null, List.of()
        ));

        String modelsSuffix = resultId != null ? "models_" + resultId : "models_frozen";
        String ruleSuffix = resultId != null ? "rule.json_" + resultId : "rule.json_frozen";
        String modelsFqn = SEAWEED_PREFIX + modelsSuffix;
        String ruleFqn = SEAWEED_PREFIX + ruleSuffix;
        String modelsPath = resultId != null ? "s3://" + ArchiveStorage.BUCKET + "/features/" + resultId + "/models" : null;
        String rulePath = resultId != null ? "s3://" + ArchiveStorage.BUCKET + "/features/" + resultId + "/rule.json" : null;
        String modelsDesc = featureDesc + (featureIdentity != null && StringUtils.hasText(featureIdentity.modelsSha256())
                ? " · `" + featureIdentity.modelsSha256() + "`" : "");
        String ruleDesc = featureDesc + (featureIdentity != null && StringUtils.hasText(featureIdentity.ruleVersion())
                ? " · `" + featureIdentity.ruleVersion() + "`" : "");

        addEntity(nodes, details, new EntityDetail(
                modelsFqn, "container", modelsSuffix, "冻结市场状态模型", modelsFqn,
                "SeaweedFS", modelsDesc, modelsPath, null, null, List.of("json"), null, null, List.of()
        ));
        addEntity(nodes, details, new EntityDetail(
                ruleFqn, "container", ruleSuffix, "冻结高波动预警规则", ruleFqn,
                "SeaweedFS", ruleDesc, rulePath, null, null, List.of("json"), null, null, List.of()
        ));

        String riskDailyFqn = MYSQL_ALERTS_PREFIX + "risk_daily";
        String alertEventFqn = MYSQL_ALERTS_PREFIX + "alert_event";
        addEntity(nodes, details, new EntityDetail(
                riskDailyFqn, "table", "risk_daily", "risk_daily", riskDailyFqn,
                "MySQL", featureDesc + " · 每日高波动风险评分决策表",
                null, null, null, List.of(), null, null, RISK_DAILY_COLUMNS
        ));
        addEntity(nodes, details, new EntityDetail(
                alertEventFqn, "table", "alert_event", "alert_event", alertEventFqn,
                "MySQL", featureDesc + " · 触发的高波动预警事件表",
                null, null, null, List.of(), null, null, ALERT_EVENT_COLUMNS
        ));

        PipelineRun featureRun = featurePub == null ? null : new PipelineRun(
                featurePub.resultBatchId(),
                "Successful",
                featurePub.publishedAt(),
                featurePub.publishedAt(),
                null
        );
        PipelineRef preparePipeline = new PipelineRef(
                "guoyuan_flink.prepare_replay", "prepare_replay", "prepare_replay",
                "guoyuan_flink.prepare_replay", featureDesc, featureRun
        );
        PipelineRef flinkPipeline = new PipelineRef(
                "guoyuan_flink.daily_features", "daily_features", "daily_features",
                "guoyuan_flink.daily_features", featureDesc, featureRun
        );
        PipelineRef riskPipeline = new PipelineRef(
                "guoyuan_flink.alert_scoring", "alert_scoring", "alert_scoring",
                "guoyuan_flink.alert_scoring", featureDesc, featureRun
        );

        String assetParquet = parquetFqns.get("dwd_asset_daily");
        String indicatorParquet = parquetFqns.get("dwd_indicator_value");
        String dimAsset = dimFqns.get("dwd_asset_daily");
        String dailyFqn = CLICKHOUSE_PREFIX + "dws_asset_daily_feature";
        String marketFqn = CLICKHOUSE_PREFIX + "dws_market_daily_feature";
        String regimeFqn = CLICKHOUSE_PREFIX + "ads_asset_daily_regime";
        String eventFqn = CLICKHOUSE_PREFIX + "ads_asset_pattern_event";
        String evidenceFqn = CLICKHOUSE_PREFIX + "ads_asset_pattern_evidence";
        String lateFqn = CLICKHOUSE_PREFIX + "audit_flink_late_observation";

        addEdge(edges, seenEdges, assetParquet, replayTopicFqn, "按交易日生成行情观测和日终封口消息。", preparePipeline, List.of());
        addEdge(edges, seenEdges, indicatorParquet, replayTopicFqn, "筛选商品成交额指标观测。", preparePipeline, List.of());
        addEdge(edges, seenEdges, replayTopicFqn, dailyFqn, "按资产和观测类型计算日频及滚动特征。", flinkPipeline, List.of());
        addEdge(edges, seenEdges, dimAsset, dailyFqn, "按代码及观测类型写入历史资产 ID。", flinkPipeline, List.of(
                new ColumnMapping(List.of(dimAsset + ".asset_id"), dailyFqn + ".asset_id", "按历史资产目录查找")
        ));
        addEdge(edges, seenEdges, replayTopicFqn, marketFqn, "对齐四指数和国债曲线，计算成交额与流动性。", flinkPipeline, List.of());
        addEdge(edges, seenEdges, indicatorParquet, marketFqn, "用成交额和前 20 个有效观测计算流动性。", flinkPipeline, List.of(
                new ColumnMapping(List.of(indicatorParquet + ".value"), marketFqn + ".turnover_trillion", "换算为万亿元"),
                new ColumnMapping(List.of(indicatorParquet + ".value"), marketFqn + ".liquidity_20", "当期成交额除以前 20 期均值，再减 1")
        ));
        addEdge(edges, seenEdges, dailyFqn, regimeFqn, "从同一结果批次的有效单资产特征读取模型输入。", flinkPipeline, List.of(
                new ColumnMapping(List.of(dailyFqn + ".feature_version"), regimeFqn + ".feature_version", "对应输入特征版本"),
                new ColumnMapping(List.of(dailyFqn + ".asset_id"), regimeFqn + ".asset_id", "对应同一资产")
        ));
        addEdge(edges, seenEdges, modelsFqn, regimeFqn, "按 model_version 读取冻结标准化、PCA 和聚类参数。", flinkPipeline, List.of());
        addEdge(edges, seenEdges, dailyFqn, eventFqn, "根据指标交叉和标准分数识别模式。", flinkPipeline, List.of(
                new ColumnMapping(List.of(dailyFqn + ".event_rule_id"), eventFqn + ".event_rule_id", "对应同一事件规则")
        ));
        addEdge(edges, seenEdges, regimeFqn, eventFqn, "根据连续状态推断判定状态切换。", flinkPipeline, List.of());
        addEdge(edges, seenEdges, eventFqn, evidenceFqn, "Flink CEP 将匹配证据关联到同一事件。", flinkPipeline, List.of(
                new ColumnMapping(List.of(eventFqn + ".event_id"), evidenceFqn + ".event_id", "匹配已有事件")
        ));
        addEdge(edges, seenEdges, replayTopicFqn, lateFqn, "留存封口后迟到的 Kafka 观测。", flinkPipeline, List.of());
        addEdge(edges, seenEdges, dailyFqn, vectorTopicFqn, "同一滚动窗口生成高波动风险向量。", flinkPipeline, List.of());
        addEdge(edges, seenEdges, modelsFqn, vectorTopicFqn, "使用冻结模型中的波动率阈值。", flinkPipeline, List.of());
        addEdge(edges, seenEdges, vectorTopicFqn, riskDailyFqn, "评分并写入 MySQL 每日预警决策。", riskPipeline, List.of());
        addEdge(edges, seenEdges, ruleFqn, riskDailyFqn, "加载冻结逻辑回归系数和触发阈值。", riskPipeline, List.of());
        addEdge(edges, seenEdges, riskDailyFqn, alertEventFqn, "同一事务登记触发的预警。", riskPipeline, List.of(
                new ColumnMapping(List.of(riskDailyFqn + ".rule_version"), alertEventFqn + ".rule_version", "对应决策规则"),
                new ColumnMapping(List.of(riskDailyFqn + ".trade_date"), alertEventFqn + ".trade_date", "对应决策交易日")
        ));

        return new CatalogSnapshot(nodes, details, edges, historyReadyCount, resultId);
    }

    private static LineageGraph sliceSubgraph(String table, String rootId, CatalogSnapshot snapshot) {
        Map<String, List<LineageEdge>> incoming = new LinkedHashMap<>();
        Map<String, List<LineageEdge>> outgoing = new LinkedHashMap<>();
        for (LineageEdge edge : snapshot.edges()) {
            incoming.computeIfAbsent(edge.toEntity(), ignored -> new ArrayList<>()).add(edge);
            outgoing.computeIfAbsent(edge.fromEntity(), ignored -> new ArrayList<>()).add(edge);
        }

        Set<String> includedNodes = new LinkedHashSet<>();
        Set<LineageEdge> includedEdges = new LinkedHashSet<>();
        includedNodes.add(rootId);

        // Traverse upstream up to UPSTREAM_DEPTH
        Map<String, Integer> upVisited = new LinkedHashMap<>();
        ArrayDeque<String> upQueue = new ArrayDeque<>();
        upVisited.put(rootId, 0);
        upQueue.add(rootId);
        while (!upQueue.isEmpty()) {
            String current = upQueue.poll();
            int depth = upVisited.get(current);
            if (depth >= UPSTREAM_DEPTH) {
                continue;
            }
            for (LineageEdge edge : incoming.getOrDefault(current, List.of())) {
                includedEdges.add(edge);
                includedNodes.add(edge.fromEntity());
                if (!upVisited.containsKey(edge.fromEntity())) {
                    upVisited.put(edge.fromEntity(), depth + 1);
                    upQueue.add(edge.fromEntity());
                }
            }
        }

        // Traverse downstream up to DOWNSTREAM_DEPTH
        Map<String, Integer> downVisited = new LinkedHashMap<>();
        ArrayDeque<String> downQueue = new ArrayDeque<>();
        downVisited.put(rootId, 0);
        downQueue.add(rootId);
        while (!downQueue.isEmpty()) {
            String current = downQueue.poll();
            int depth = downVisited.get(current);
            if (depth >= DOWNSTREAM_DEPTH) {
                continue;
            }
            for (LineageEdge edge : outgoing.getOrDefault(current, List.of())) {
                includedEdges.add(edge);
                includedNodes.add(edge.toEntity());
                if (!downVisited.containsKey(edge.toEntity())) {
                    downVisited.put(edge.toEntity(), depth + 1);
                    downQueue.add(edge.toEntity());
                }
            }
        }

        List<LineageNode> subNodes = includedNodes.stream()
                .map(snapshot.nodes()::get)
                .filter(node -> node != null)
                .toList();
        return new LineageGraph(table, rootId, subNodes, List.copyOf(includedEdges));
    }

    private static List<ColumnMapping> buildFactMappings(String parquetFqn, String factFqn,
                                                         HistorySpec spec, List<ColumnInfo> factColumns) {
        Set<String> factNames = new LinkedHashSet<>();
        for (ColumnInfo col : factColumns) {
            factNames.add(col.name());
        }
        Set<String> parquetNames = new LinkedHashSet<>();
        for (ColumnInfo col : spec.parquetColumns()) {
            parquetNames.add(col.name());
        }
        List<ColumnMapping> mappings = new ArrayList<>();
        List<String> shared = new ArrayList<>(factNames);
        shared.retainAll(parquetNames);
        shared.sort(String::compareTo);
        for (String name : shared) {
            String fn = name.endsWith("_detail") ? "解析结构化数值明细" : "导入";
            mappings.add(new ColumnMapping(List.of(parquetFqn + "." + name), factFqn + "." + name, fn));
        }
        mappings.add(new ColumnMapping(
                List.of(parquetFqn + "." + spec.businessCode()),
                factFqn + "." + spec.idColumn(),
                "按字典业务代码查找 ID"
        ));
        if ("dwd_calendar_release".equals(spec.table())) {
            mappings.add(new ColumnMapping(
                    List.of(parquetFqn + ".raw_name"),
                    factFqn + ".fallback_name",
                    "未匹配字典时保留原始名称"
            ));
        }
        return List.copyOf(mappings);
    }

    private Optional<BatchMeta> loadReadyBatch(String dataset) {
        try {
            return mysql.sql("""
                    SELECT b.batch_id, b.manifest_key, b.created_at, b.ready_at
                    FROM ingest_batch b
                    JOIN ingest_package p ON p.package_id = b.package_id
                    WHERE b.dataset = :dataset AND b.status = 'ready' AND p.status = 'ready'
                    ORDER BY b.ready_at DESC, b.batch_id DESC
                    LIMIT 1
                    """).param("dataset", dataset)
                    .query((row, idx) -> new BatchMeta(
                            row.getString("batch_id"),
                            row.getString("manifest_key"),
                            formatTimestamp(row.getTimestamp("created_at")),
                            formatTimestamp(row.getTimestamp("ready_at"))
                    ))
                    .optional();
        } catch (DataAccessException ignored) {
            return Optional.empty();
        }
    }

    private Map<String, Long> loadRowCounts(String batchId) {
        try {
            Map<String, Long> result = new LinkedHashMap<>();
            mysql.sql("""
                    SELECT target_table, row_count
                    FROM ingest_result
                    WHERE batch_id = :batch AND status = 'ready'
                    """).param("batch", batchId)
                    .query((row, idx) -> {
                        result.put(row.getString("target_table"), row.getLong("row_count"));
                        return null;
                    }).list();
            return result;
        } catch (DataAccessException ignored) {
            return Map.of();
        }
    }

    private Optional<ManifestMeta> loadManifest(String manifestKey) {
        if (!StringUtils.hasText(manifestKey)) {
            return Optional.empty();
        }
        try (InputStream stream = archive.getObject(GetObjectRequest.builder()
                .bucket(ArchiveStorage.BUCKET).key(manifestKey).build())) {
            JsonNode root = json.readTree(stream);
            List<String> sourceKeys = new ArrayList<>();
            JsonNode sources = root.path("sources");
            if (sources.isArray()) {
                for (JsonNode src : sources) {
                    String key = src.path("object_key").asString("");
                    if (StringUtils.hasText(key)) {
                        sourceKeys.add(key);
                    }
                }
            }
            ArtifactMeta facts = parseArtifact(root.path("facts"));
            ArtifactMeta dictionary = parseArtifact(root.path("dictionary"));
            return Optional.of(new ManifestMeta(List.copyOf(sourceKeys), facts, dictionary));
        } catch (RuntimeException | java.io.IOException ignored) {
            return Optional.empty();
        }
    }

    private Optional<FeaturePublication> loadLatestFeatureResult() {
        try {
            FeaturePublicationRows rows = warehouse.query("""
                    SELECT r.result_batch_id AS resultBatchId, p.manifest_key AS manifestKey,
                           toString(p.published_at) AS publishedAt
                    FROM current_feature_result AS r
                    INNER JOIN feature_result_publication AS p
                        ON r.batch_id = p.batch_id AND r.result_batch_id = p.result_batch_id
                    ORDER BY p.published_at DESC
                    LIMIT 1
                    FORMAT JSON
                    """, Map.of(), FeaturePublicationRows.class);
            if (rows.data() == null || rows.data().isEmpty()) {
                return Optional.empty();
            }
            return Optional.of(rows.data().getFirst());
        } catch (RestClientException ignored) {
            return Optional.empty();
        }
    }

    private Optional<FeatureIdentity> loadFeatureIdentity(String manifestKey) {
        if (!StringUtils.hasText(manifestKey)) {
            return Optional.empty();
        }
        try (InputStream stream = archive.getObject(GetObjectRequest.builder()
                .bucket(ArchiveStorage.BUCKET).key(manifestKey).build())) {
            JsonNode root = json.readTree(stream);
            return Optional.of(new FeatureIdentity(
                    root.path("models_sha256").asString(""),
                    root.path("rule_version").asString("")
            ));
        } catch (RuntimeException | java.io.IOException ignored) {
            return Optional.empty();
        }
    }

    private List<ColumnInfo> loadClickhouseColumns(String table) {
        try {
            ClickhouseColumnRows rows = warehouse.query("""
                    SELECT name, type
                    FROM system.columns
                    WHERE database = currentDatabase() AND table = {table:String}
                    ORDER BY position
                    FORMAT JSON
                    """, Map.of("table", table), ClickhouseColumnRows.class);
            if (rows.data() == null) {
                return List.of();
            }
            return rows.data().stream()
                    .map(col -> new ColumnInfo(col.name(), logicalType(col.type()), col.type(), null))
                    .toList();
        } catch (RestClientException ignored) {
            return List.of();
        }
    }

    private Long loadClickhouseTableRows(String table) {
        try {
            TableRowsResponse rows = warehouse.query("""
                    SELECT total_rows AS totalRows
                    FROM system.tables
                    WHERE database = currentDatabase() AND name = {table:String}
                    LIMIT 1
                    SETTINGS output_format_json_quote_64bit_integers = 0
                    FORMAT JSON
                    """, Map.of("table", table), TableRowsResponse.class);
            if (rows.data() == null || rows.data().isEmpty()) {
                return null;
            }
            return rows.data().getFirst().totalRows();
        } catch (RestClientException ignored) {
            return null;
        }
    }

    private List<ColumnInfo> loadMysqlColumns(String table) {
        try {
            return mysql.sql("""
                    SELECT COLUMN_NAME, COLUMN_TYPE
                    FROM information_schema.COLUMNS
                    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table
                    ORDER BY ORDINAL_POSITION
                    """).param("table", table)
                    .query((row, idx) -> {
                        String name = row.getString(1);
                        String nativeType = row.getString(2);
                        return new ColumnInfo(name, logicalType(nativeType), nativeType, null);
                    })
                    .list();
        } catch (DataAccessException ignored) {
            return List.of();
        }
    }

    private static ArtifactMeta parseArtifact(JsonNode node) {
        String path = node.path("path").asString("");
        String fileName = path.contains("/") ? path.substring(path.lastIndexOf('/') + 1) : path;
        Long bytes = node.hasNonNull("bytes") ? node.path("bytes").asLong() : null;
        Long rows = node.hasNonNull("rows") ? node.path("rows").asLong() : null;
        String sha = node.path("sha256").asString("");
        return new ArtifactMeta(fileName, bytes, rows, StringUtils.hasText(sha) ? sha : null);
    }

    private static String buildArtifactDescription(String batchId, String sha256, Long rows) {
        List<String> parts = new ArrayList<>();
        if (batchId != null) {
            parts.add("批次 `" + batchId + "`");
        }
        if (sha256 != null) {
            parts.add("SHA-256 `" + sha256 + "`");
        }
        if (rows != null) {
            parts.add(rows + " 行");
        }
        return parts.isEmpty() ? null : String.join(" · ", parts);
    }

    private static void addEntity(Map<String, LineageNode> nodes, Map<String, EntityDetail> details, EntityDetail detail) {
        details.put(detail.fullyQualifiedName(), detail);
        nodes.put(detail.fullyQualifiedName(), new LineageNode(
                detail.fullyQualifiedName(),
                detail.type(),
                detail.name(),
                detail.displayName(),
                detail.fullyQualifiedName(),
                extractService(detail.fullyQualifiedName()),
                detail.description(),
                detail.rowCount()
        ));
    }

    private static void addEdge(List<LineageEdge> edges, Set<String> seen, String from, String to,
                                String description, PipelineRef pipeline, List<ColumnMapping> columns) {
        if (!StringUtils.hasText(from) || !StringUtils.hasText(to)) {
            return;
        }
        String key = from + "->" + to;
        if (!seen.add(key)) {
            return;
        }
        edges.add(new LineageEdge(from, to, description, pipeline != null ? "PipelineLineage" : "Manual", pipeline, columns));
    }

    private static String logicalType(String nativeType) {
        if (!StringUtils.hasText(nativeType)) {
            return "UNKNOWN";
        }
        String base = nativeType.trim();
        while (base.startsWith("Nullable(") || base.startsWith("LowCardinality(")) {
            int open = base.indexOf('(');
            int close = base.lastIndexOf(')');
            if (close <= open) {
                break;
            }
            base = base.substring(open + 1, close);
        }
        int paren = base.indexOf('(');
        if (paren > 0) {
            base = base.substring(0, paren);
        }
        int space = base.indexOf(' ');
        if (space > 0) {
            base = base.substring(0, space);
        }
        return LOGICAL_TYPES.getOrDefault(base, LOGICAL_TYPES.getOrDefault(base.toLowerCase(), base.toUpperCase()));
    }

    private static String extractService(String fqn) {
        int dot = fqn.indexOf('.');
        return dot > 0 ? fqn.substring(0, dot) : fqn;
    }

    private static String formatTimestamp(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant().toString();
    }

    private static String trimOrNull(String value) {
        return StringUtils.hasText(value) ? value.trim() : null;
    }

    record Status(boolean connected, String source, int historyDatasetsReady, boolean featuresReady, String reason) {}

    record LineageGraph(String table, String rootId, List<LineageNode> nodes, List<LineageEdge> edges) {}

    record LineageNode(String id, String type, String name, String displayName,
                       String fullyQualifiedName, String service, String description, Long rowCount) {}

    record LineageEdge(String fromEntity, String toEntity, String description, String source,
                       PipelineRef pipeline, List<ColumnMapping> columnsLineage) {}

    record PipelineRef(String id, String name, String displayName, String fullyQualifiedName,
                       String description, PipelineRun lastRun) {}

    record PipelineRun(String executionId, String status, String startedAt, String finishedAt, Long rowsProcessed) {}

    record ColumnMapping(List<String> fromColumns, String toColumn, String function) {}

    record EntityDetail(String id, String type, String name, String displayName, String fullyQualifiedName,
                        String serviceType, String description, String fullPath, Long sizeBytes,
                        Long numberOfObjects, List<String> fileFormats, Integer partitions,
                        Long rowCount, List<ColumnInfo> columns) {}

    record ColumnInfo(String name, String dataType, String dataTypeDisplay, String description) {}

    private record HistorySpec(String table, String odsDisplayName, String dimensionTable,
                               String businessCode, String idColumn, List<String> dictionaryFields,
                               List<ColumnInfo> parquetColumns) {}

    private record BatchMeta(String batchId, String manifestKey, String createdAt, String readyAt) {}

    private record ArtifactMeta(String fileName, Long bytes, Long rows, String sha256) {}

    private record ManifestMeta(List<String> sourceKeys, ArtifactMeta facts, ArtifactMeta dictionary) {}

    private record FeaturePublication(String resultBatchId, String manifestKey, String publishedAt) {}

    private record FeaturePublicationRows(List<FeaturePublication> data) {}

    private record FeatureIdentity(String modelsSha256, String ruleVersion) {}

    private record ClickhouseColumn(String name, String type) {}

    private record ClickhouseColumnRows(List<ClickhouseColumn> data) {}

    private record TableRowsEntry(Long totalRows) {}

    private record TableRowsResponse(List<TableRowsEntry> data) {}

    private record CatalogSnapshot(Map<String, LineageNode> nodes, Map<String, EntityDetail> details,
                                   List<LineageEdge> edges, int historyReadyCount, String featureResultId) {}
}
