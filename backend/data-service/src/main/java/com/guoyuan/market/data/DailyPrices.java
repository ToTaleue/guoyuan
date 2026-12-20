package com.guoyuan.market.data;

import java.math.BigDecimal;
import java.time.LocalDate;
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

    record Point(LocalDate tradeDate, BigDecimal value, String sourceFileId, long sourceLine) {
    }

    record PointRows(List<Point> data) {
    }

    record LatestDate(LocalDate tradeDate) {
    }

    record LatestDateRows(List<LatestDate> data) {
    }
}
