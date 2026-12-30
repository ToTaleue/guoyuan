package org.guoyuan.features;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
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
    private final boolean integrated;
    private final boolean precomputed;
    private final Cache<PublishedQuery, String> publishedReads = Caffeine.newBuilder()
            .maximumWeight(8 * 1024 * 1024)
            .weigher((PublishedQuery key, String value) -> Math.max(1, value.length() * 2))
            .expireAfterWrite(Duration.ofMinutes(10)).build();

    private record PublishedQuery(String publication, String sql, Map<String, String> parameters) {}
    private Boolean hasSnapshotParts;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();

    @Autowired
    Warehouse(ObjectMapper json) throws IOException {
        this(json, URI.create("http://clickhouse:8123/"), Files.readString(Path.of("/run/guoyuan/ch_reader")).strip(),
                Boolean.parseBoolean(System.getenv("GUOYUAN_FEATURE_WAREHOUSE")),
                Boolean.parseBoolean(System.getenv("GUOYUAN_PRECOMPUTED_FEATURES")));
    }

    Warehouse(ObjectMapper json, URI endpoint, String password) {
        this(json, endpoint, password, false, false);
    }

    Warehouse(ObjectMapper json, URI endpoint, String password, boolean integrated, boolean precomputed) {
        this.integrated = integrated;
        this.precomputed = integrated && precomputed;
        this.json = json;
        this.password = password;
        this.endpoint = endpoint;
    }

    JsonNode replaySnapshotParts() {
        if (integrated) return null;
        if (hasSnapshotParts == null) {
            hasSnapshotParts = query("EXISTS TABLE guoyuan.replay_snapshot_parts", Map.of())
                    .getFirst().required("result").asInt() == 1;
        }
        if (!hasSnapshotParts) return null;
        return query("SELECT parts FROM guoyuan.replay_snapshot_parts", Map.of()).getFirst().required("parts");
    }

    // Read key columns for every day, then materialize the wide feature vectors only at the last date.
    List<JsonNode> latest() {
        return latest(null);
    }

    List<JsonNode> latest(Long round) {
        if (integrated) {
            return query("SELECT * FROM guoyuan_data.feature_latest ORDER BY batch_id, wind_code, measure", Map.of());
        }
        String filter = round == null ? "" : " WHERE replay_round = " + round;
        return query("""
            WITH latest AS (
                SELECT batch_id, wind_code, measure, max(trade_date) AS last_date, count() AS observations
                FROM guoyuan.daily FINAL%s GROUP BY batch_id, wind_code, measure
            )
            SELECT d.*, s.observations, (SELECT count() FROM guoyuan.late FINAL%s) AS late_count
            FROM (
                SELECT * FROM guoyuan.daily FINAL
                WHERE %s(batch_id, wind_code, measure, trade_date) IN
                     (SELECT batch_id, wind_code, measure, last_date FROM latest)
            ) AS d INNER JOIN latest AS s USING (batch_id, wind_code, measure)
            ORDER BY d.batch_id, d.wind_code, d.measure
            """.formatted(filter, filter, round == null ? "" : "replay_round = " + round + " AND "), Map.of());
    }

    private static void range(String batch, int limit, LocalDate before) {
        if (!batch.matches("[0-9a-f]{64}") || limit < 1 || limit > 600 ||
            before.getYear() < 1900 || before.isAfter(LocalDate.of(2300, 1, 1)))
            throw new IllegalArgumentException("Invalid history range");
    }

    private static void dateRange(String batch, LocalDate from, LocalDate to) {
        if (!batch.matches("[0-9a-f]{64}") || from.getYear() < 1900 || to.getYear() > 2299
                || from.isAfter(to) || from.plusDays(59).isBefore(to))
            throw new IllegalArgumentException("Invalid market range");
    }

    List<JsonNode> states(String batch, LocalDate from, LocalDate to) {
        dateRange(batch, from, to);
        return query("""
            SELECT batch_id, wind_code, measure, trade_date, state_name
            FROM guoyuan.daily FINAL
            WHERE batch_id = {batch:String} AND NOT simulated
              AND trade_date BETWEEN {from:Date32} AND {to:Date32}
            ORDER BY wind_code, measure, trade_date
            """, Map.of("batch", batch, "from", from.toString(), "to", to.toString()));
    }

    List<JsonNode> shockRows(String batch, LocalDate from, LocalDate to) {
        dateRange(batch, from, to);
        // Retain five prior sufficiently covered dates even across holidays. Never fill gaps.
        return query("""
            SELECT wind_code, measure, trade_date, movement, volatility_95, model_version
            FROM (
                SELECT wind_code, measure, trade_date, volatility_95, model_version,
                       if(measure = 'yield', yield_change_1d_bp, return_1d) AS movement,
                       count() OVER (PARTITION BY trade_date) AS coverage
                FROM guoyuan.daily FINAL
                WHERE batch_id = {batch:String} AND NOT simulated AND trade_date <= {to:Date32}
                  AND window_status = 'ok' AND trade_date > model_train_end AND model_version IS NOT NULL
                  AND isFinite(movement) AND isFinite(volatility_95) AND volatility_95 > 0
            )
            WHERE trade_date >= {from:Date32} OR coverage >= {minimum:UInt32}
            QUALIFY trade_date >= {from:Date32} OR dense_rank() OVER
                (PARTITION BY trade_date < {from:Date32} ORDER BY trade_date DESC) <= {lookback:UInt32}
            ORDER BY trade_date, wind_code
            """, Map.of("batch", batch, "from", from.toString(), "to", to.toString(),
                    "minimum", Integer.toString(ShockBreadth.MIN_ASSETS),
                    "lookback", Integer.toString(ShockBreadth.LOOKBACK)));
    }

    // Normalize each prediction first. Sum missing dimensions as zero, then weight each asset equally.
    List<JsonNode> importance(String batch, LocalDate asOf) {
        range(batch, 1, asOf);
        if (asOf.getYear() >= 2300) throw new IllegalArgumentException("Invalid cutoff");
        return query("""
            WITH per_asset AS (
                SELECT batch_id, feature_version, wind_code, measure,
                       min(trade_date) AS first_day, max(trade_date) AS last_day,
                       count() AS n, uniqExact(model_version) AS models,
                       sumMap(model_features, arrayMap(x -> abs(x) / norm, feature_contributions)) AS totals
                FROM (
                    SELECT batch_id, feature_version, wind_code, measure, model_version, trade_date,
                           model_features, feature_contributions,
                           arraySum(x -> abs(x), feature_contributions) AS norm
                    FROM guoyuan.daily FINAL
                    WHERE batch_id = {batch:String} AND trade_date <= {cutoff:Date32} AND NOT simulated
                      AND window_status = 'ok' AND state IS NOT NULL AND model_version IS NOT NULL
                      AND length(model_features) = length(feature_contributions)
                )
                WHERE isFinite(norm) AND norm > 0
                GROUP BY batch_id, feature_version, wind_code, measure
            ), combined AS (
                SELECT batch_id, feature_version, min(first_day) AS first_trade_date,
                       max(last_day) AS last_trade_date, toUInt32(count()) AS asset_count,
                       toUInt32(sum(models)) AS model_count, toUInt32(sum(n)) AS sample_count,
                       sumMap(totals.1, arrayMap(x -> x / n, totals.2)) AS scores
                FROM per_asset GROUP BY batch_id, feature_version
            )
            SELECT batch_id, feature_version, first_trade_date, last_trade_date, asset_count, model_count,
                   sample_count, feature_key, total / asset_count AS importance_share
            FROM combined ARRAY JOIN scores.1 AS feature_key, scores.2 AS total
            ORDER BY feature_version, importance_share DESC, feature_key
            """, Map.of("batch", batch, "cutoff", asOf.toString()));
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
                SELECT trade_date, wind_code, simulated, value, ema_50, macd_dif, feature_version, momentum_20, rsi_14,
                       toBool(has(model_features, 'momentum_scaled_20')) AS equity_inputs,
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
    List<JsonNode> events(String batch, String asset, int limit, LocalDate before, String eventType) {
        range(batch, limit, before);
        if (!asset.matches("[A-Za-z0-9._-]{0,48}") || limit > 100
                || !List.of("", "macd_bullish", "macd_bearish", "shock_up", "shock_down",
                            "regime_switch", "shock_then_switch").contains(eventType))
            throw new IllegalArgumentException("Invalid event request");
        return query("""
            SELECT d.*,
                   if(has(d.event_types, 'shock_then_switch'),
                      toBool(m.gap > 0 AND m.gap <= d.event_horizon AND m.shock_date = d.cep_start
                             AND abs(m.shock_z - d.cep_start_z) < 1e-9), NULL) AS cep_verified,
                   nullIf(m.gap, 0) AS cep_gap
            FROM (
                SELECT batch_id, trade_date, wind_code, display_name, measure, state_name, model_version,
                       feature_version, indicator_version, event_version, event_rule_id, event_id, event_types,
                       anomaly_z_20, previous_state_name, switch_start, cep_start, cep_start_z,
                       event_z, event_confirm, event_horizon, macd_dif, macd_dea, source_file_id, source_line,
                       simulated, source_available_at, available_at, sample_count, window_status
                FROM guoyuan.daily FINAL
                WHERE batch_id = {batch:String} AND trade_date < {before:Date32}
                  AND ({asset:String} = '' OR wind_code = {asset:String}) AND notEmpty(event_types)
                  AND ({kind:String} = '' OR has(event_types, {kind:String}))
                QUALIFY dense_rank() OVER (ORDER BY trade_date DESC) <= {size:UInt32}
            ) d
            LEFT ANY JOIN (
                SELECT event_id AS match_id, event_rule_id AS match_rule, shock_date, shock_z, gap
                FROM guoyuan.cep_match FINAL WHERE batch_id = {batch:String}
            ) m ON d.event_id = m.match_id AND d.event_rule_id = m.match_rule
            ORDER BY d.trade_date DESC, d.wind_code, d.measure
            """, Map.of("batch", batch, "asset", asset, "kind", eventType,
                       "size", Integer.toString(limit), "before", before.toString()));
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
        String response = null;
        // Only published historical results are immutable. Re-read the publication for every
        // lookup so a new result for the same historical batch cannot reuse the old answer.
        if (precomputed && parameters.containsKey("batch")) {
            String batch = parameters.get("batch");
            String publication = publication(batch);
            if (publication != null) {
                var key = new PublishedQuery(publication, sql, Map.copyOf(parameters));
                response = publishedReads.get(key, ignored -> {
                    String loaded = queryBody(sql, parameters);
                    // A concurrent publication may have changed the view during the read.
                    return publication.equals(publication(batch)) ? loaded : null;
                });
            }
        }
        if (response == null) response = queryBody(sql, parameters);
        // Parse anew because group votes and callers can mutate JSON nodes.
        return response.lines().filter(s -> !s.isBlank()).map(s -> json.readTree(s)).toList();
    }

    private String publication(String batch) {
        String result = queryBody("""
                SELECT result_batch_id, published_at FROM guoyuan_data.feature_result_publication
                WHERE batch_id = {batch:FixedString(64)}
                ORDER BY published_at DESC, result_batch_id DESC LIMIT 1
                """, Map.of("batch", batch));
        return result.isBlank() ? null : result;
    }

    private String queryBody(String sql, Map<String, String> parameters) {
        // Keep timed-out reads from accumulating behind the scheduled snapshot refresh.
        var url = new StringBuilder("?readonly=1&wait_end_of_query=1&output_format_json_quote_decimals=1"
                + "&max_threads=2&max_execution_time=5&timeout_before_checking_execution_speed=0"
                + "&do_not_merge_across_partitions_select_final=1"
                + "&cancel_http_readonly_queries_on_client_close=1");
        parameters.forEach((k, v) -> url.append("&param_").append(k).append("=")
                .append(URLEncoder.encode(v, StandardCharsets.UTF_8)));
        if (integrated) {
            sql = sql.replace("guoyuan.daily FINAL", "guoyuan_data.feature_daily")
                    .replace("guoyuan.late FINAL", "guoyuan_data.feature_late")
                    .replace("guoyuan.market_group FINAL", "guoyuan_data.feature_market_group")
                    .replace("guoyuan.cep_match FINAL", "guoyuan_data.feature_cep_match");
        }
        var request = HttpRequest.newBuilder(endpoint.resolve(url.toString())).timeout(Duration.ofSeconds(6))
                .header("X-ClickHouse-User", "stream_reader").header("X-ClickHouse-Key", password)
                .POST(HttpRequest.BodyPublishers.ofString(sql + " FORMAT JSONEachRow")).build();
        try {
            var response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) throw new IllegalStateException("Warehouse HTTP " + response.statusCode());
            return response.body();
        } catch (IOException e) {
            throw new IllegalStateException("ClickHouse connection unavailable", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted", e);
        }
    }
}
