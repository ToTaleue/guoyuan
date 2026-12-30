package com.guoyuan.market.data;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Supplier;


import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientException;

import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
class DataQualityController {
    private static final Logger LOG = LoggerFactory.getLogger(DataQualityController.class);
    private static final List<String> CONTENT_TYPES = List.of("news", "x_post", "wechat", "research_report");
    private static final List<String> AUDIT_COUNTS = List.of("input", "input_cells", "blank", "merged", "rejected", "conflict");
    private static final String PRICES = "dwd_asset_daily";
    private static final String INDICATORS = "dwd_indicator_value";
    private static final String CALENDAR = "dwd_calendar_release";

    private final JdbcClient mysql;
    private final AssetCatalog catalog;
    private final WarehouseQuery warehouse;
    private final S3Client archive;
    private final ContentSearch search;
    private final ObjectMapper json;
    private final String contentManifest;
    private final Cache<String, Report> reports = Caffeine.newBuilder().maximumSize(1)
            .expireAfterWrite(Duration.ofMinutes(1)).build();

    DataQualityController(JdbcClient mysql, AssetCatalog catalog, WarehouseQuery warehouse, S3Client archive,
                          ContentSearch search, ObjectMapper json,
                          @Value("${guoyuan.quality.content-manifest:}") String contentManifest) {
        this.mysql = mysql;
        this.catalog = catalog;
        this.warehouse = warehouse;
        this.archive = archive;
        this.search = search;
        this.json = json;
        this.contentManifest = contentManifest;
    }

    @GetMapping("/api/data/quality")
    Report report() {
        return reports.get("current", ignored -> measure());
    }

    private Report measure() {
        var checkedAt = Instant.now();
        var checkedDate = LocalDate.ofInstant(checkedAt, ZoneOffset.UTC);
        var sources = new ArrayList<SourceQuality>();
        sources.add(history(PRICES, checkedDate, "trade_date", "tuple(asset_id, trade_date, measure)",
                "countIf(source_line = 0)", "NULL", "0"));
        sources.add(history(INDICATORS, checkedDate, "observation_date", "tuple(indicator_id, observation_date)",
                "countIf(source_row = 0 OR empty(source_sheet) OR empty(source_column))", "countIf(isNull(available_at))", "0"));
        sources.add(history(CALENDAR, checkedDate, "release_date", "tuple(release_id, release_version)",
                "countIf(isNull(series_id))", "countIf(isNull(available_at))",
                "countIf(former_status = 'review' OR forecast_status = 'review' OR actual_status = 'review')"));
        var content = attempt("content warehouse", this::contentCounts);
        var indexed = attempt("content search index", search::sourceCoverage);
        var manifest = attempt("content delivery manifest", this::readContentManifest);
        for (var type : CONTENT_TYPES) {
            Long rows = content == null ? null : content.getOrDefault(type, 0L);
            var expected = manifest == null || !manifest.path("source_counts").isObject() ? null
                    : manifest.path("source_counts").path(type).asLong(0);
            var index = indexed == null ? null : indexed.getOrDefault(type, new ContentSearch.SourceCoverage(0, null, null, 0));
            var verifiedIndex = index != null && rows != null && index.rows() == rows ? index : null;
            var lastDate = verifiedIndex == null ? null : verifiedIndex.lastDate();
            var checks = rows == null ? List.<Check>of() : List.of(
                    check("warehouse_rows", "COMPLETENESS", rows, expected),
                    check("search_rows", "CONSISTENCY", index == null ? null : index.rows(), rows),
                    check("missing_published_at", "TIMELINESS", verifiedIndex == null ? null : verifiedIndex.missingPublishedAt(), null),
                    coverageAge(checkedDate, lastDate));
            sources.add(new SourceQuality(type, manifest == null ? null : manifest.path("package_id").asString(null),
                    null, verifiedIndex == null ? null : verifiedIndex.firstDate(), lastDate,
                    rows != null, checks));
        }
        return new Report(checkedAt.toString(), List.copyOf(sources));
    }

    private SourceQuality history(String dataset, LocalDate checkedDate, String dateColumn, String key, String invalidReferences,
                                  String missingTime, String requiresReview) {
        String batch = attempt(dataset + " ready batch", () -> catalog.readyBatch(dataset).orElse(null));
        if (batch == null) return new SourceQuality(dataset, null, null, null, null, false, List.of());
        var metadata = attempt(dataset + " batch metadata", () -> mysql.sql("""
                SELECT b.manifest_key, b.ready_at, r.row_count
                FROM ingest_batch b LEFT JOIN ingest_result r ON r.batch_id = b.batch_id
                  AND r.target_table = b.dataset AND r.status = 'ready'
                WHERE b.batch_id = :batch
                """).param("batch", batch).query((row, index) -> {
                    var readyAt = row.getObject("ready_at", LocalDateTime.class);
                    return new HistoryBatch(row.getString("manifest_key"),
                            readyAt == null ? null : readyAt.toInstant(ZoneOffset.UTC).toString(), row.getObject("row_count", Long.class));
                }).single());
        var stats = attempt(dataset + " warehouse", () -> warehouse.query("""
                SELECT count() AS rows, minOrNull(%1$s) AS firstDate, maxOrNull(%1$s) AS lastDate,
                       rows - uniqExact(%2$s) AS duplicateRows, %3$s AS invalidReferences,
                       %4$s AS missingTime, %5$s AS requiresReview
                FROM %6$s WHERE batch_id = {batch:FixedString(64)}
                SETTINGS output_format_json_quote_64bit_integers = 0, max_execution_time = 4 FORMAT JSON
                """.formatted(dateColumn, key, invalidReferences, missingTime, requiresReview, dataset),
                Map.of("batch", batch), HistoryRows.class).data().getFirst());
        if (stats == null) {
            return new SourceQuality(dataset, batch, metadata == null ? null : metadata.readyAt(), null, null, false, List.of());
        }

        var checks = new ArrayList<Check>();
        var manifest = metadata == null ? null : attempt(dataset + " archive manifest", () -> readHistoryManifest(metadata.manifestKey()));
        checks.add(check("warehouse_rows", "COMPLETENESS", stats.rows(),
                manifest == null ? null : number(manifest.path("facts").path("rows"))));
        checks.add(check("import_result_rows", "CONSISTENCY", metadata == null ? null : metadata.importedRows(), stats.rows()));
        checks.add(check("duplicate_keys", "CONSISTENCY", stats.duplicateRows(), 0L));
        checks.add(check(dataset.equals(CALENDAR) ? "unmapped_series" : "missing_source_locator",
                "CONSISTENCY", stats.invalidReferences(), 0L));
        if (dataset.equals(CALENDAR)) checks.add(check("calendar_review", "CONSISTENCY", stats.requiresReview(), 0L));
        checks.add(coverageAge(checkedDate, stats.lastDate()));
        if (stats.missingTime() != null) checks.add(check("missing_available_at", "TIMELINESS", stats.missingTime(), null));
        if (manifest != null) {
            for (var name : AUDIT_COUNTS) {
                var value = number(manifest.path("counts").path(name));
                if (value != null) checks.add(check(name, "COMPLETENESS", value, null));
            }
        }
        return new SourceQuality(dataset, batch, metadata == null ? null : metadata.readyAt(), stats.firstDate(),
                stats.lastDate(), true, List.copyOf(checks));
    }

    private Map<String, Long> contentCounts() {
        var counts = new HashMap<String, Long>();
        mysql.sql("SELECT source_type, COUNT(*) FROM dwd_content_item GROUP BY source_type")
                .query((RowCallbackHandler) row -> counts.put(row.getString(1), row.getLong(2)));
        return counts;
    }

    private JsonNode readContentManifest() {
        if (contentManifest.isBlank()) return null;
        try (var input = Files.newInputStream(Path.of(contentManifest))) {
            return json.readTree(input);
        } catch (IOException error) {
            LOG.warn("Content quality baseline is unavailable: {}", error.getClass().getSimpleName());
            return null;
        }
    }

    private JsonNode readHistoryManifest(String key) {
        var request = GetObjectRequest.builder().bucket(ArchiveStorage.BUCKET).key(key).build();
        try (var input = archive.getObject(request)) {
            return json.readTree(input);
        } catch (IOException error) {
            LOG.warn("History quality baseline is unavailable: {}", error.getClass().getSimpleName());
            return null;
        }
    }

    private static Long number(JsonNode node) {
        return node.isIntegralNumber() ? node.asLong() : null;
    }

    private static <T> T attempt(String source, Supplier<T> query) {
        try {
            return query.get();
        } catch (DataAccessException | RestClientException | SdkException | tools.jackson.core.JacksonException error) {
            LOG.warn("Quality check unavailable for {}: {}", source, error.getClass().getSimpleName());
            return null;
        }
    }

    private static Check coverageAge(LocalDate checkedDate, LocalDate lastDate) {
        Long days = lastDate == null ? null : ChronoUnit.DAYS.between(lastDate, checkedDate);
        return check("coverage_age_days", "TIMELINESS", days, null);
    }

    private static Check check(String name, String dimension, Long observed, Long expected) {
        boolean hasBaseline = switch (name) {
            case "warehouse_rows", "search_rows", "import_result_rows" -> true;
            default -> false;
        };
        String status = "OBSERVED";
        if (observed == null || hasBaseline && expected == null) status = "UNVERIFIED";
        else if (expected != null) status = Objects.equals(observed, expected) ? "PASS" : "REVIEW";
        return new Check(name, dimension, observed, expected, status);
    }

    record HistoryBatch(String manifestKey, String readyAt, Long importedRows) {}
    record HistoryStats(long rows, LocalDate firstDate, LocalDate lastDate, long duplicateRows,
                        long invalidReferences, Long missingTime, long requiresReview) {}
    record HistoryRows(List<HistoryStats> data) {}
    record Check(String name, String dimension, Long observed, Long expected, String status) {}
    record SourceQuality(String source, String batchId, String readyAt, LocalDate firstDate, LocalDate lastDate,
                         boolean available, List<Check> checks) {}
    record Report(String checkedAt, List<SourceQuality> sources) {}
}
