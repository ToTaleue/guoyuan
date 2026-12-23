package com.guoyuan.market.data;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.net.URI;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

@RestController
class IndicatorController {
    private final JdbcClient mysql;
    private final AssetCatalog catalog;
    private final WarehouseQuery warehouse;
    private final URI lineageUrl;

    IndicatorController(JdbcClient mysql, AssetCatalog catalog, WarehouseQuery warehouse,
                        @Value("${guoyuan.openmetadata.base-url}") String metadataUrl) {
        this.mysql = mysql;
        this.catalog = catalog;
        this.warehouse = warehouse;
        this.lineageUrl = URI.create(metadataUrl).resolve("/table/guoyuan_clickhouse.default.guoyuan_data.dwd_indicator_value/lineage");
    }

    @GetMapping("/api/data/indicators")
    List<Indicator> indicators() {
        Map<String, Coverage> coverage = new HashMap<>();
        warehouse.query("""
                SELECT toString(indicator_id) AS indicatorId, min(observation_date) AS startDate,
                       max(observation_date) AS endDate, count() AS rowCount
                FROM dwd_indicator_value WHERE batch_id = {batch:FixedString(64)}
                GROUP BY indicator_id SETTINGS max_execution_time = 4 FORMAT JSON
                """, Map.of("batch", readyBatch()), CoverageRows.class).data()
                .forEach(row -> coverage.put(row.indicatorId(), row));
        return mysql.sql("SELECT indicator_id, indicator_code, name, frequency, unit FROM dim_indicator ORDER BY indicator_code")
                .query((row, index) -> new Indicator(row.getString("indicator_id"), row.getString("indicator_code"),
                        row.getString("name"), row.getString("frequency"), row.getString("unit"),
                        coverage.get(row.getString("indicator_id")))).list();
    }

    @GetMapping("/api/data/indicators/{indicatorId}/observations")
    Observations observations(@PathVariable BigInteger indicatorId,
                              @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
                              @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
        if (indicatorId.signum() <= 0 || indicatorId.bitLength() > 64 ||
                from.isBefore(LocalDate.of(1900, 1, 1)) || to.isAfter(LocalDate.of(2300, 1, 1)) ||
                !from.isBefore(to) || ChronoUnit.DAYS.between(from, to) > 3660) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use a positive UInt64 and a date range of 1 to 3660 days");
        }
        String batch = readyBatch();
        if (mysql.sql("SELECT indicator_id FROM dim_indicator WHERE indicator_id = :id")
                .param("id", indicatorId).query(String.class).optional().isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Indicator does not exist");
        }
        var points = warehouse.query("""
                SELECT observation_date AS date, value, source_file_id AS sourceFileId,
                       source_sheet AS sourceSheet, source_row AS sourceRow, source_column AS sourceColumn
                FROM dwd_indicator_value
                WHERE indicator_id = {id:UInt64} AND batch_id = {batch:FixedString(64)}
                  AND observation_date BETWEEN {from:Date32} AND {through:Date32}
                ORDER BY observation_date
                SETTINGS output_format_json_quote_decimals = 1, max_execution_time = 4 FORMAT JSON
                """, Map.of("id", indicatorId, "batch", batch, "from", from, "through", to.minusDays(1)), PointRows.class).data();
        return new Observations(indicatorId.toString(), from, to, points, lineageUrl, batch);
    }

    private String readyBatch() {
        return catalog.readyBatch("dwd_indicator_value").orElseThrow(() ->
                new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Indicator batch is not ready"));
    }

    @ExceptionHandler({DataAccessException.class, RestClientException.class})
    ProblemDetail unavailable() {
        return ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, "Indicator warehouse is unavailable");
    }

    record Coverage(String indicatorId, LocalDate startDate, LocalDate endDate, long rowCount) {}
    record CoverageRows(List<Coverage> data) {}
    record Indicator(String indicatorId, String code, String name, String frequency, String unit, Coverage coverage) {}
    record Point(LocalDate date, BigDecimal value, String sourceFileId, String sourceSheet, long sourceRow, String sourceColumn) {}
    record PointRows(List<Point> data) {}
    record Observations(String indicatorId, LocalDate from, LocalDate to, List<Point> points, URI lineageUrl, String batchId) {}
}
