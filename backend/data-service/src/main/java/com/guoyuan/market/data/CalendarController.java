package com.guoyuan.market.data;

import java.math.BigDecimal;
import java.net.URI;
import java.time.LocalDate;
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
class CalendarController {
    private final JdbcClient mysql;
    private final AssetCatalog catalog;
    private final WarehouseQuery warehouse;
    private final URI lineageUrl;

    CalendarController(JdbcClient mysql, AssetCatalog catalog, WarehouseQuery warehouse,
                       @Value("${guoyuan.openmetadata.base-url}") String metadataUrl) {
        this.mysql = mysql;
        this.catalog = catalog;
        this.warehouse = warehouse;
        this.lineageUrl = URI.create(metadataUrl).resolve("/table/guoyuan_clickhouse.default.guoyuan_data.dwd_calendar_release/lineage");
    }

    @GetMapping("/api/data/calendar")
    CalendarDay day(@RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date) {
        if (date != null && (date.getYear() < 1900 || date.getYear() >= 2300)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Date outside supported range");
        }
        String batch = catalog.readyBatch("dwd_calendar_release").orElseThrow(() ->
                new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Calendar batch is not ready"));
        if (date == null) {
            date = warehouse.query("""
                    SELECT maxOrNull(release_date) AS date FROM dwd_calendar_release
                    WHERE batch_id = {batch:FixedString(64)} FORMAT JSON
                    """, Map.of("batch", batch), DateRows.class).data().getFirst().date();
            if (date == null) {
                return new CalendarDay(null, List.of(), lineageUrl, batch);
            }
        }
        var rows = warehouse.query("""
                SELECT release_id AS releaseId, release_clock AS clock, toString(series_id) AS seriesId,
                       region_code AS regionCode, fallback_name AS fallbackName,
                       former_value AS formerValue, former_status AS formerStatus, former_detail AS formerDetail,
                       forecast_value AS forecastValue, forecast_status AS forecastStatus, forecast_detail AS forecastDetail,
                       actual_value AS actualValue, actual_status AS actualStatus, actual_detail AS actualDetail
                FROM (
                    SELECT * FROM dwd_calendar_release
                    WHERE batch_id = {batch:FixedString(64)} AND release_date = {date:Date32}
                    ORDER BY release_version DESC LIMIT 1 BY release_id
                )
                ORDER BY clock, releaseId
                SETTINGS output_format_json_quote_decimals = 1, output_format_json_named_tuples_as_objects = 1,
                         max_execution_time = 4
                FORMAT JSON
                """, Map.of("batch", batch, "date", date), CalendarRows.class).data();
        Map<String, Definition> definitions = new HashMap<>();
        var ids = rows.stream().map(Release::seriesId).filter(id -> id != null).distinct().toList();
        if (!ids.isEmpty()) {
            mysql.sql("SELECT series_id, name, unit, category FROM dim_indicator_definition WHERE series_id IN (:ids)")
                    .param("ids", ids).query((row, index) -> new Definition(row.getString("series_id"),
                            row.getString("name"), row.getString("unit"), row.getString("category")))
                    .list().forEach(item -> definitions.put(item.seriesId(), item));
        }
        return new CalendarDay(date, rows.stream().map(row -> new Event(row, definitions.get(row.seriesId()))).toList(), lineageUrl, batch);
    }

    @GetMapping("/api/data/calendar/{releaseId}/source")
    CalendarSource releaseSource(@PathVariable String releaseId, @RequestParam String batchId) {
        if (!releaseId.matches("[0-9a-f]{64}") || !batchId.matches("[0-9a-f]{64}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid calendar record identifier");
        }
        if (!catalog.readyBatch("dwd_calendar_release").filter(batchId::equals).isPresent()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Calendar batch not found");
        }
        return warehouse.query("""
                SELECT source_file_id AS sourceId, source_sheet AS sheet, source_row AS row
                FROM dwd_calendar_source
                WHERE batch_id = {batchId:FixedString(64)} AND release_id = {releaseId:FixedString(64)}
                LIMIT 1 FORMAT JSON
                """, Map.of("batchId", batchId, "releaseId", releaseId), SourceRows.class).data().stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Calendar source not found"));
    }

    @ExceptionHandler({DataAccessException.class, RestClientException.class})
    ProblemDetail unavailable() {
        return ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, "Calendar warehouse is unavailable");
    }

    record Detail(BigDecimal lower, BigDecimal upper, Map<String, Integer> votes,
                  BigDecimal reference_value, String reference_kind) {}
    record Release(String releaseId, int clock, String seriesId, long regionCode, String fallbackName,
                   BigDecimal formerValue, String formerStatus, Detail formerDetail,
                   BigDecimal forecastValue, String forecastStatus, Detail forecastDetail,
                   BigDecimal actualValue, String actualStatus, Detail actualDetail) {}
    record LatestDate(LocalDate date) {}
    record DateRows(List<LatestDate> data) {}
    record CalendarRows(List<Release> data) {}
    record Definition(String seriesId, String name, String unit, String category) {}
    record Event(Release release, Definition definition) {}
    record CalendarDay(LocalDate date, List<Event> events, URI lineageUrl, String batchId) {}
    record CalendarSource(String sourceId, String sheet, int row) {}
    record SourceRows(List<CalendarSource> data) {}
}
