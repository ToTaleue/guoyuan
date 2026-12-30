package com.guoyuan.market.data;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import com.github.benmanes.caffeine.cache.LoadingCache;
import com.github.benmanes.caffeine.cache.Ticker;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.ForkJoinPool;
import java.util.stream.Collectors;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import tools.jackson.databind.ObjectMapper;

@RestController
class SourceCatalogController {
    private static final Logger LOG = LoggerFactory.getLogger(SourceCatalogController.class);
    private static final String PRICES = "dwd_asset_daily";
    private static final String INDICATORS = "dwd_indicator_value";
    private static final String CALENDAR = "dwd_calendar_release";
    private static final String CONTENT_KEY = "content";
    private final JdbcClient mysql;
    private final AssetCatalog catalog;
    private final WarehouseQuery warehouse;
    private final S3Client archive;
    private final ObjectMapper json;
    private final Cache<HistoryKey, List<SourceFile>> history = Caffeine.newBuilder()
            .maximumSize(12).expireAfterWrite(Duration.ofMinutes(10)).build();
    private final LoadingCache<String, List<SourceFile>> content;

    private record HistoryKey(String dataset, String batch) {}

    @Autowired
    SourceCatalogController(JdbcClient mysql, AssetCatalog catalog, WarehouseQuery warehouse, S3Client archive,
                            ObjectMapper json,
                            @Value("${guoyuan.sources.content-cache-refresh:30s}") Duration contentRefresh,
                            @Value("${guoyuan.sources.content-cache-expire:120s}") Duration contentExpire) {
        this(mysql, catalog, warehouse, archive, json, contentRefresh, contentExpire,
                Ticker.systemTicker(), ForkJoinPool.commonPool());
    }

    SourceCatalogController(JdbcClient mysql, AssetCatalog catalog, WarehouseQuery warehouse, S3Client archive,
                            ObjectMapper json, Duration contentRefresh, Duration contentExpire,
                            Ticker ticker, Executor executor) {
        this.mysql = mysql;
        this.catalog = catalog;
        this.warehouse = warehouse;
        this.archive = archive;
        this.json = json;
        if (contentExpire.isZero() || contentExpire.isNegative()) {
            this.content = null;
        } else {
            var builder = Caffeine.newBuilder()
                    .maximumSize(1)
                    .expireAfterWrite(contentExpire)
                    .ticker(ticker)
                    .executor(executor);
            if (!contentRefresh.isZero() && !contentRefresh.isNegative()
                    && contentRefresh.compareTo(contentExpire) < 0) {
                builder.refreshAfterWrite(contentRefresh);
            }
            this.content = builder.build(ignored -> List.copyOf(loadContentFiles()));
        }
    }

    @GetMapping("/api/data/sources")
    List<SourceFile> files() throws IOException {
        var files = new ArrayList<SourceFile>();
        var priceBatch = readyBatch(PRICES);
        var indicatorBatch = readyBatch(INDICATORS);
        var calendarBatch = readyBatch(CALENDAR);
        files.addAll(historyFiles(PRICES, priceBatch, "prices", """
                SELECT source_file_id AS sourceId, '' AS sheet, count() AS rows,
                       min(trade_date) AS startDate, max(trade_date) AS endDate,
                       min(source_line) AS sampleRow, '' AS sampleColumn,
                       argMin(trade_date, source_line) AS sampleDate,
                       argMin(toString(value), source_line) AS sampleValue
                FROM dwd_asset_daily WHERE batch_id = {batch:FixedString(64)}
                GROUP BY source_file_id
                """));
        files.addAll(historyFiles(INDICATORS, indicatorBatch, "indicators", """
                SELECT source_file_id AS sourceId, source_sheet AS sheet, rows, startDate, endDate,
                       tupleElement(sample, 1) AS sampleRow, tupleElement(sample, 2) AS sampleColumn,
                       tupleElement(sample, 3) AS sampleDate, tupleElement(sample, 4) AS sampleValue
                FROM (
                    SELECT source_file_id, source_sheet, count() AS rows,
                           min(observation_date) AS startDate, max(observation_date) AS endDate,
                           argMin(tuple(source_row, source_column, observation_date, toString(value)),
                                  tuple(source_row, source_column)) AS sample
                    FROM dwd_indicator_value WHERE batch_id = {batch:FixedString(64)}
                    GROUP BY source_file_id, source_sheet
                )
                """));
        files.addAll(historyFiles(CALENDAR, calendarBatch, "calendar", """
                SELECT s.source_file_id AS sourceId, s.source_sheet AS sheet, count() AS rows,
                       min(r.release_date) AS startDate, max(r.release_date) AS endDate,
                       min(s.source_row) AS sampleRow, '' AS sampleColumn,
                       argMin(r.release_date, s.source_row) AS sampleDate,
                       tupleElement(argMin(tuple(toString(r.actual_value)), s.source_row), 1) AS sampleValue
                FROM dwd_calendar_source s
                ANY INNER JOIN (SELECT release_id, release_date, actual_value FROM dwd_calendar_release
                                WHERE batch_id = {batch:FixedString(64)}) r ON s.release_id = r.release_id
                WHERE s.batch_id = {batch:FixedString(64)}
                GROUP BY s.source_file_id, s.source_sheet
                """));
        files.addAll(contentFiles());
        return files;
    }

    private String readyBatch(String dataset) {
        return catalog.readyBatch(dataset).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Historical dataset is not ready"));
    }

    private List<SourceFile> historyFiles(String dataset, String batch, String category, String sql) throws IOException {
        // The caller always checks the currently ready batch. Historical imports publish
        // immutable manifests and facts; live content uses a short refreshAfterWrite cache.
        try {
            return history.get(new HistoryKey(dataset, batch), key -> {
                try {
                    return List.copyOf(loadHistoryFiles(key.dataset(), key.batch(), category, sql));
                } catch (IOException error) {
                    throw new UncheckedIOException(error);
                }
            });
        } catch (UncheckedIOException error) {
            throw error.getCause();
        }
    }

    private List<SourceFile> loadHistoryFiles(String dataset, String batch, String category, String sql) throws IOException {
        var counts = warehouse.query(sql + " ORDER BY sheet SETTINGS output_format_json_quote_64bit_integers = 0 FORMAT JSON",
                Map.of("batch", batch), SheetRows.class).data().stream().collect(Collectors.groupingBy(Sheet::sourceId));
        var manifestKey = mysql.sql("SELECT manifest_key FROM ingest_batch WHERE batch_id = :batch")
                .param("batch", batch).query(String.class).single();
        var request = GetObjectRequest.builder().bucket(ArchiveStorage.BUCKET).key(manifestKey).build();
        var files = new ArrayList<SourceFile>();
        try (var input = archive.getObject(request)) {
            for (var source : json.readTree(input).path("sources")) {
                var id = source.path("sha256").asString();
                var name = source.path("source_name").asString();
                boolean dictionary = dataset.equals(PRICES) && name.endsWith("/代码对照.csv");
                var sheets = counts.getOrDefault(id, List.of());
                long rows = dictionary ? dictionaryRows(batch) : sheets.stream().mapToLong(Sheet::rows).sum();
                var start = sheets.stream().map(Sheet::startDate).min(LocalDate::compareTo).orElse(null);
                var end = sheets.stream().map(Sheet::endDate).max(LocalDate::compareTo).orElse(null);
                files.add(new SourceFile(id, name, category, rows, start, end, sheets, dictionary, null, null));
            }
        }
        return files;
    }

    private long dictionaryRows(String batch) {
        return mysql.sql("SELECT row_count FROM ingest_result WHERE batch_id = :batch AND target_table = 'dim_asset' AND status = 'ready'")
                .param("batch", batch).query(Long.class).single();
    }

    private List<SourceFile> contentFiles() {
        return content == null ? loadContentFiles() : content.get(CONTENT_KEY);
    }

    private List<SourceFile> loadContentFiles() {
        return mysql.sql("""
                SELECT s.source_file_id, s.source_name, i.source_type, c.row_count, i.content_date, c.sample_id
                FROM (SELECT source_file_id, COUNT(*) AS row_count, MIN(content_id) AS sample_id
                      FROM dwd_content_item GROUP BY source_file_id) c
                JOIN dwd_content_item i ON i.content_id = c.sample_id
                JOIN source_file s ON s.source_file_id = c.source_file_id
                WHERE i.source_type IN ('news', 'x_post', 'wechat', 'research_report')
                ORDER BY s.source_name
                """).query(SourceCatalogController::contentFile).list();
    }

    private static SourceFile contentFile(ResultSet row, int index) throws SQLException {
        String type = row.getString("source_type");
        long rows = row.getLong("row_count");
        var date = rows == 1 ? row.getObject("content_date", LocalDate.class) : null;
        return new SourceFile(row.getString("source_file_id"), row.getString("source_name"),
                type.equals("research_report") ? "research" : "news", rows, date, date, List.of(),
                false, type, row.getString("sample_id"));
    }

    @ExceptionHandler({DataAccessException.class, RestClientException.class, SdkException.class, IOException.class})
    ProblemDetail unavailable(Exception error) {
        LOG.warn("Source catalog query failed: {}", error.getClass().getSimpleName());
        return ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, "Source catalog is unavailable");
    }

    record Sheet(String sourceId, String sheet, long rows, LocalDate startDate, LocalDate endDate,
                 int sampleRow, String sampleColumn, LocalDate sampleDate, String sampleValue) {}
    record SheetRows(List<Sheet> data) {}
    record SourceFile(String sourceId, String name, String category, long rows, LocalDate startDate, LocalDate endDate,
                      List<Sheet> sheets, boolean dictionary, String sourceType, String contentId) {}
}
