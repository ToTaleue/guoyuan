package com.guoyuan.market.data;

import java.math.BigDecimal;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Repository;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

@Repository
class DailyPrices {

    private static final String FILTER = """
            FROM dwd_asset_daily
            WHERE asset_id = {assetId:UInt64}
              AND measure = {measure:String}
              AND batch_id = {batchId:FixedString(64)}
            """;

    private final RestClient clickhouse;

    DailyPrices(@Value("${guoyuan.clickhouse.url}") String url,
                @Value("${guoyuan.clickhouse.database}") String database,
                @Value("${guoyuan.clickhouse.username}") String username,
                @Value("${guoyuan.clickhouse.password}") String password) {
        var http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
        var requestFactory = new JdkClientHttpRequestFactory(http);
        requestFactory.setReadTimeout(Duration.ofSeconds(5));
        this.clickhouse = RestClient.builder().baseUrl(url).requestFactory(requestFactory)
                .defaultHeaders(headers -> {
                    headers.setBasicAuth(username, password);
                    headers.set("X-ClickHouse-Database", database);
                })
                .build();
    }

    Optional<LocalDate> latestDate(AssetCatalog.Asset asset, String batchId) {
        var rows = query("SELECT maxOrNull(trade_date) AS tradeDate\n" + FILTER + "FORMAT JSON",
                Map.of("assetId", asset.assetId(), "measure", asset.measure(), "batchId", batchId), LatestDateRows.class);
        return Optional.ofNullable(rows.data().getFirst().tradeDate());
    }

    List<Point> between(AssetCatalog.Asset asset, String batchId, LocalDate from, LocalDate to) {
        var sql = "SELECT trade_date AS tradeDate, value\n" + FILTER + """
                  AND trade_date BETWEEN {from:Date32} AND {through:Date32}
                ORDER BY trade_date
                SETTINGS output_format_json_quote_decimals = 1, max_execution_time = 4
                FORMAT JSON
                """;
        return query(sql, Map.of("assetId", asset.assetId(), "measure", asset.measure(), "batchId", batchId,
                "from", from, "through", to.minusDays(1)), PointRows.class).data();
    }

    private <T> T query(String sql, Map<String, ?> parameters, Class<T> responseType) {
        T response = clickhouse.post().uri(uri -> {
            uri.path("/");
            parameters.keySet().forEach(name -> uri.queryParam("param_" + name, "{" + name + "}"));
            return uri.build(parameters);
        }).contentType(MediaType.TEXT_PLAIN).body(sql).retrieve().body(responseType);
        if (response == null) {
            throw new RestClientException("Empty ClickHouse response");
        }
        return response;
    }

    record Point(LocalDate tradeDate, BigDecimal value) {
    }

    record PointRows(List<Point> data) {
    }

    record LatestDate(LocalDate tradeDate) {
    }

    record LatestDateRows(List<LatestDate> data) {
    }
}
