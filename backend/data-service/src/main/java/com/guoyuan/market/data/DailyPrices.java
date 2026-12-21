package com.guoyuan.market.data;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.springframework.stereotype.Repository;

@Repository
class DailyPrices {

    private static final String FILTER = """
            FROM dwd_asset_daily
            WHERE asset_id = {assetId:UInt64}
              AND measure = {measure:String}
              AND batch_id = {batchId:FixedString(64)}
            """;

    private final WarehouseQuery warehouse;

    DailyPrices(WarehouseQuery warehouse) {
        this.warehouse = warehouse;
    }

    Map<AssetMeasure, List<SummaryPoint>> recent(String batchId) {
        var rows = warehouse.query("""
                SELECT toString(asset_id) AS assetId, measure, trade_date AS tradeDate, value
                FROM dwd_asset_daily
                WHERE batch_id = {batchId:FixedString(64)}
                ORDER BY asset_id, measure, trade_date DESC
                LIMIT 35 BY asset_id, measure
                SETTINGS output_format_json_quote_decimals = 1, max_execution_time = 4
                FORMAT JSON
                """, Map.of("batchId", batchId), SummaryRows.class).data();
        Map<AssetMeasure, List<SummaryPoint>> grouped = new HashMap<>();
        for (var row : rows) {
            grouped.computeIfAbsent(new AssetMeasure(row.assetId(), row.measure()), ignored -> new ArrayList<>())
                    .add(new SummaryPoint(row.tradeDate(), row.value()));
        }
        grouped.replaceAll((key, points) -> List.copyOf(points.reversed()));
        return grouped;
    }

    Optional<LocalDate> latestDate(AssetCatalog.Asset asset, String batchId) {
        var rows = warehouse.query("SELECT maxOrNull(trade_date) AS tradeDate\n" + FILTER + "FORMAT JSON",
                Map.of("assetId", asset.assetId(), "measure", asset.measure(), "batchId", batchId), LatestDateRows.class);
        return Optional.ofNullable(rows.data().getFirst().tradeDate());
    }

    List<Point> between(AssetCatalog.Asset asset, String batchId, LocalDate from, LocalDate to) {
        var sql = "SELECT trade_date AS tradeDate, value, source_file_id AS sourceFileId, source_line AS sourceLine\n" + FILTER + """
                  AND trade_date BETWEEN {from:Date32} AND {through:Date32}
                ORDER BY trade_date
                SETTINGS output_format_json_quote_decimals = 1, max_execution_time = 4
                FORMAT JSON
                """;
        return warehouse.query(sql, Map.of("assetId", asset.assetId(), "measure", asset.measure(), "batchId", batchId,
                "from", from, "through", to.minusDays(1)), PointRows.class).data();
    }

    record AssetMeasure(String assetId, String measure) {
    }

    record SummaryPoint(LocalDate tradeDate, BigDecimal value) {
    }

    record SummaryRow(String assetId, String measure, LocalDate tradeDate, BigDecimal value) {
    }

    record SummaryRows(List<SummaryRow> data) {
    }

    record Point(LocalDate tradeDate, BigDecimal value, String sourceFileId, long sourceLine) {
    }

    record PointRows(List<Point> data) {
    }

    record LatestDate(LocalDate tradeDate) {
    }

    record LatestDateRows(List<LatestDate> data) {
    }
}
