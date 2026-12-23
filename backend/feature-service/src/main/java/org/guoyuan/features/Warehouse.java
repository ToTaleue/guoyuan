package org.guoyuan.features;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Component
class Warehouse {
    private final ObjectMapper json;
    private final String password;
    private final URI endpoint;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();

    @Autowired
    Warehouse(ObjectMapper json) throws IOException {
        this(json, URI.create("http://clickhouse:8123/"), Files.readString(Path.of("/run/guoyuan/ch_reader")).strip());
    }

    Warehouse(ObjectMapper json, URI endpoint, String password) {
        this.json = json;
        this.password = password;
        this.endpoint = endpoint;
    }

    List<JsonNode> latest() {
        return query("""
            SELECT *, count() OVER (PARTITION BY batch_id, wind_code, measure) AS observations,
                   (SELECT count() FROM guoyuan.late FINAL) AS late_count
            FROM guoyuan.daily FINAL
            ORDER BY batch_id, wind_code, measure, trade_date DESC
            LIMIT 1 BY batch_id, wind_code, measure
            """, Map.of());
    }

    private static void range(String batch, int limit, LocalDate before) {
        if (!batch.matches("[0-9a-f]{64}") || limit < 1 || limit > 600 ||
            before.getYear() < 1900 || before.isAfter(LocalDate.of(2300, 1, 1)))
            throw new IllegalArgumentException("Invalid history range");
    }

    List<JsonNode> groups(String batch, int limit, LocalDate before, boolean votes) {
        range(batch, limit, before);
        var days = query("""
            SELECT * FROM guoyuan.market_group FINAL
            WHERE batch_id = {batch:String} AND trade_date < {before:Date32}
              AND group_version = 'guoyuan-groups-v1'
            ORDER BY trade_date DESC LIMIT {size:UInt32}
            """, Map.of("batch", batch, "size", Integer.toString(limit), "before", before.toString()));
        if (votes && !days.isEmpty()) {
            // Two bounded reads per page. Never substitute an earlier day's vote for a missing index.
            var quotes = query("""
                SELECT trade_date, wind_code, simulated, value, ema_50, macd_dif, feature_version,
                       indicator_version, state, state_name, model_version, source_available_at,
                       available_at, sample_count, window_status
                FROM guoyuan.daily FINAL
                WHERE batch_id = {batch:String} AND trade_date BETWEEN {oldest:Date32} AND {newest:Date32}
                  AND measure = 'close' AND wind_code IN ('000300.SH','000905.SH','000852.SH','399006.SZ')
                """, Map.of("batch", batch, "oldest", days.getLast().required("trade_date").asString(),
                        "newest", days.getFirst().required("trade_date").asString()));
            EquityVotes.attach(days, quotes);
        }
        return days;
    }

    // LIMIT counts dates. All assets with events on a returned date travel together,
    // so a date-only cursor cannot lose other events on the last page boundary.
    List<JsonNode> events(String batch, String asset, int limit, LocalDate before) {
        range(batch, limit, before);
        if (!asset.matches("[A-Za-z0-9._-]{0,48}") || limit > 100)
            throw new IllegalArgumentException("Invalid event request");
        return query("""
            SELECT batch_id, trade_date, wind_code, display_name, measure, state_name, model_version,
                   feature_version, indicator_version, event_version, event_rule_id, event_id, event_types,
                   anomaly_z_20, previous_state_name, switch_start, cep_start, cep_start_z,
                   event_z, event_confirm, event_horizon, macd_dif, macd_dea, source_file_id, source_line,
                   simulated, source_available_at, available_at, sample_count, window_status
            FROM guoyuan.daily FINAL
            WHERE batch_id = {batch:String} AND trade_date < {before:Date32}
              AND ({asset:String} = '' OR wind_code = {asset:String}) AND notEmpty(event_types)
            QUALIFY dense_rank() OVER (ORDER BY trade_date DESC) <= {size:UInt32}
            ORDER BY trade_date DESC, wind_code, measure
            """, Map.of("batch", batch, "asset", asset, "size", Integer.toString(limit), "before", before.toString()));
    }

    List<JsonNode> history(String batch, String asset, String measure, int limit, LocalDate before) {
        range(batch, limit, before);
        if (!asset.matches("[A-Za-z0-9._-]{1,48}") || !List.of("yield", "close").contains(measure))
            throw new IllegalArgumentException("Invalid asset");
        return query("""
            SELECT * FROM guoyuan.daily FINAL
            WHERE batch_id = {batch:String} AND wind_code = {asset:String}
              AND measure = {measure:String} AND trade_date < {before:Date32}
            ORDER BY trade_date DESC LIMIT {size:UInt32}
            """, Map.of("batch", batch, "asset", asset, "measure", measure, "size", Integer.toString(limit),
                    "before", before.toString()));
    }

    private List<JsonNode> query(String sql, Map<String, String> parameters) {
        var url = new StringBuilder("?readonly=1&wait_end_of_query=1&output_format_json_quote_decimals=1");
        parameters.forEach((k, v) -> url.append("&param_").append(k).append("=")
                .append(URLEncoder.encode(v, StandardCharsets.UTF_8)));
        var request = HttpRequest.newBuilder(endpoint.resolve(url.toString())).timeout(Duration.ofSeconds(6))
                .header("X-ClickHouse-User", "stream_reader").header("X-ClickHouse-Key", password)
                .POST(HttpRequest.BodyPublishers.ofString(sql + " FORMAT JSONEachRow")).build();
        try {
            var response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) throw new IllegalStateException("Warehouse HTTP " + response.statusCode());
            return response.body().lines().filter(s -> !s.isBlank()).map(s -> json.readTree(s)).toList();
        } catch (IOException e) {
            throw new IllegalStateException("ClickHouse connection unavailable", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted", e);
        }
    }
}
