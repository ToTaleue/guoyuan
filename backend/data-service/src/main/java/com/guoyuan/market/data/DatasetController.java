package com.guoyuan.market.data;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

@RestController
class DatasetController {
    private final JdbcClient mysql;
    private final AssetCatalog catalog;
    private final WarehouseQuery warehouse;
    private final URI metadataUrl;

    DatasetController(JdbcClient mysql, AssetCatalog catalog, WarehouseQuery warehouse,
                      @Value("${guoyuan.openmetadata.base-url}") String metadataUrl) {
        this.mysql = mysql;
        this.catalog = catalog;
        this.warehouse = warehouse;
        this.metadataUrl = URI.create(metadataUrl);
    }

    @GetMapping("/api/data/datasets")
    List<Dataset> datasets() {
        var datasets = new ArrayList<Dataset>();
        for (var name : List.of("dwd_asset_daily", "dwd_indicator_value", "dwd_calendar_release")) {
            String batch = catalog.readyBatch(name).orElseThrow(() ->
                    new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Historical dataset is not ready"));
            var results = mysql.sql("""
                    SELECT target_table, row_count, status FROM ingest_result
                    WHERE batch_id = :batch ORDER BY target_table
                    """).param("batch", batch).query((row, index) -> new Target(row.getString("target_table"),
                            row.getLong("row_count"), row.getString("status"))).list();
            datasets.add(new Dataset(name, batch, results, metadataUrl.resolve("/table/guoyuan_clickhouse.default.guoyuan_data." + name + "/lineage")));
        }
        return datasets;
    }

    @GetMapping("/api/data/calendar/quality")
    CalendarQuality calendarQuality() {
        String batch = catalog.readyBatch("dwd_calendar_release").orElseThrow(() ->
                new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Calendar batch is not ready"));
        return warehouse.query("""
                SELECT count() AS rows, countIf(isNotNull(series_id)) AS matched,
                       countIf(isNull(series_id)) AS unmatched,
                       sumMap(map(former_status, toUInt64(1))) AS former,
                       sumMap(map(forecast_status, toUInt64(1))) AS forecast,
                       sumMap(map(actual_status, toUInt64(1))) AS actual
                FROM dwd_calendar_release WHERE batch_id = {batch:FixedString(64)}
                SETTINGS output_format_json_quote_64bit_integers = 0, max_execution_time = 4 FORMAT JSON
                """, Map.of("batch", batch), QualityRows.class).data().getFirst();
    }

    @GetMapping("/api/data/sources/{sourceId}")
    Source source(@PathVariable String sourceId) {
        if (!sourceId.matches("[0-9a-f]{64}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid source identifier");
        }
        return mysql.sql("SELECT source_file_id, source_name, size_bytes FROM source_file WHERE source_file_id = :id")
                .param("id", sourceId).query((row, index) -> new Source(row.getString("source_file_id"),
                        row.getString("source_name"), row.getLong("size_bytes"))).optional().orElseThrow(() ->
                        new ResponseStatusException(HttpStatus.NOT_FOUND, "Source not found"));
    }

    @ExceptionHandler({DataAccessException.class, RestClientException.class})
    ProblemDetail unavailable() {
        return ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, "Data catalog is unavailable");
    }

    record Target(String table, long rowCount, String status) {}
    record Dataset(String name, String batchId, List<Target> targets, URI lineageUrl) {}
    record CalendarQuality(long rows, long matched, long unmatched, Map<String, Long> former,
                           Map<String, Long> forecast, Map<String, Long> actual) {}
    record QualityRows(List<CalendarQuality> data) {}
    record Source(String sourceId, String name, long sizeBytes) {}
}
