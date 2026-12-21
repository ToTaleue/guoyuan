package com.guoyuan.market.data;

import java.math.BigInteger;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
class AssetCatalog {

    private static final String SELECT_ASSETS = """
            SELECT asset_id, wind_code, name, asset_class, measure, unit, start_date, end_date
            FROM dim_asset
            """;

    private final JdbcClient mysql;

    AssetCatalog(JdbcClient mysql) {
        this.mysql = mysql;
    }

    Optional<String> readyDailyBatch() {
        return readyBatch("dwd_asset_daily");
    }

    Optional<String> readyBatch(String dataset) {
        return mysql.sql("""
                SELECT b.batch_id
                FROM ingest_batch b
                JOIN ingest_package p ON p.package_id = b.package_id
                WHERE b.dataset = :dataset AND b.status = 'ready' AND p.status = 'ready'
                ORDER BY b.ready_at DESC, b.batch_id DESC
                LIMIT 1
                """).param("dataset", dataset).query(String.class).optional();
    }

    List<Asset> list() {
        return mysql.sql(SELECT_ASSETS + "ORDER BY asset_id").query(AssetCatalog::readAsset).list();
    }

    Optional<Asset> find(BigInteger assetId) {
        return mysql.sql(SELECT_ASSETS + "WHERE asset_id = :assetId")
                .param("assetId", assetId)
                .query(AssetCatalog::readAsset)
                .optional();
    }

    private static Asset readAsset(ResultSet row, int rowNumber) throws SQLException {
        return new Asset(row.getString("asset_id"), row.getString("wind_code"), row.getString("name"),
                row.getString("asset_class"), row.getString("measure"), row.getString("unit"),
                row.getObject("start_date", LocalDate.class), row.getObject("end_date", LocalDate.class));
    }

    record Asset(String assetId, String windCode, String name, String assetClass, String measure,
                 String unit, LocalDate startDate, LocalDate endDate) {
    }
}
