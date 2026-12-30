package org.guoyuan.features;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class FeatureApiTest {
    private static final String ID = "18446744073709551615";
    private static final String BATCH = "a".repeat(64);
    private static final String OTHER = "b".repeat(64);
    private static final String SUMMARY = """
        {"batchId":"%s","assets":[
          {"asset":{"assetId":"%s","windCode":"A.SH","unit":"index_points","measure":"close"}},
          {"asset":{"assetId":"7","windCode":"B.SH","unit":"percent","measure":"yield"}}]}
        """.formatted(BATCH, ID);
    private final ObjectMapper json = new ObjectMapper();
    private final MarketDirectory.Snapshot market = MarketDirectory.parse(json.readTree(SUMMARY));

    @Test void identifiersAreOpaqueUnsignedStringsAndCannotDisagree() {
        assertEquals(ID, market.resolve(null, "A.SH", "close").id());
        assertEquals("A.SH", market.resolve(ID, null, "close").code());
        assertEquals("B.SH", market.resolve("7", "B.SH", null).code());
        for (String invalid : List.of("0", "-1", "01", "1.0", "", "18446744073709551616"))
            assertThrows(IllegalArgumentException.class, () -> market.resolve(invalid, null, null));
        assertThrows(IllegalArgumentException.class, () -> market.resolve(null, null, null));
        assertThrows(IllegalArgumentException.class, () -> market.resolve("7", "A.SH", "close"));
        assertThrows(IllegalArgumentException.class, () -> market.resolve("7", null, "close"));
        var error = assertThrows(ResponseStatusException.class, () -> market.resolve("8", null, null));
        assertEquals(404, error.getStatusCode().value());
    }

    @Test void duplicateOrNumericIdentifiersAndIncorrectUnitsAreNotGuessed() {
        for (String body : List.of(SUMMARY.replace(ID, "7"), SUMMARY.replace("A.SH", "B.SH"),
                SUMMARY.replace("\"7\"", "7"), SUMMARY.replace(ID, "0"), SUMMARY.replace(BATCH, "unknown")))
            assertThrows(IllegalStateException.class, () -> MarketDirectory.parse(json.readTree(body)));
        assertThrows(IllegalStateException.class, () -> market.verify("B.SH", "yield", "index_points"));
        assertThrows(IllegalStateException.class, () -> market.verify("A.SH", "yield", null));
        assertThrows(IllegalStateException.class, () -> market.verify("UNKNOWN", "close", null));
    }

    @Test void camelCaseCoversNestedObjectsWithoutRewritingValuesOrTheOriginalRecord() {
        var raw = json.readTree("""
            {"batch_id":"%s","wind_code":"A.SH","measure":"close","source_available_at":null,
             "available_at":null,"sample_count":5,"window_status":"warmup","macd_hist_2x":null,
             "model_features":["return_1d","volatility_20"],"event_types":["macd_bullish"],
             "nested":[{"spread_10y_1y_bp":12.3}],"source_line":23,"trade_date":"2026-04-24"}
            """.formatted(BATCH));
        var view = FeaturePayload.convert(raw, market);
        assertEquals(ID, view.get("assetId").asString());
        assertTrue(view.get("assetId").isString());
        assertTrue(view.get("availableAt").isNull());
        assertTrue(view.get("sourceAvailableAt").isNull());
        assertTrue(view.get("macdHist2x").isNull());
        assertEquals("warmup", view.get("qualityStatus").asString());
        assertEquals(5, view.get("sampleCount").asInt());
        assertEquals("2026-04-24", view.get("tradeDate").asString());
        assertEquals("return_1d", view.get("modelFeatures").get(0).asString());
        assertEquals("return1d", view.get("modelFields").get(0).asString());
        assertEquals("macd_bullish", view.get("eventTypes").get(0).asString());
        assertEquals(12.3, view.get("nested").get(0).get("spread10y1yBp").asDouble());
        assertTrue(raw.has("wind_code"));
        assertFalse(raw.has("assetId"));
        assertFalse(view.has("wind_code"));
    }

    @Test void firstAlertsKeepTheirOwnScoreAndAssetIdentityBelowTheWatchLine() {
        var raw = json.readTree("""
            {"history":{"overview":[{"code":"A.SH","day":"2026-01-02","measure":"close","watch":false,
               "onsetAlert":true,"onsetScore":0.07}],
             "events":[{"wind_code":"A.SH","measure":"close","watch":false,"onset_score":0.07,
               "onset_alert":true,"onset_threshold":0.065,"onset_remaining":4,"cooldown_remaining":0}]},
             "alerts":{"test":{"onset_study":{"fresh_before":6,"matched_control":{"fresh_before":1}}}}}
            """);
        var view = FeaturePayload.convert(raw, market);
        var row = view.get("history").get("overview").get(0);
        assertEquals(ID, row.get("assetId").asString());
        assertEquals(BATCH, row.get("batchId").asString());
        assertFalse(row.get("watch").asBoolean());
        assertTrue(row.get("onsetAlert").asBoolean());
        var event = view.get("history").get("events").get(0);
        assertEquals(row.get("onsetScore"), event.get("onsetScore"));
        assertEquals(0.065, event.get("onsetThreshold").asDouble());
        assertEquals(4, event.get("onsetRemaining").asInt());
        assertEquals(0, event.get("cooldownRemaining").asInt());
        var study = view.get("alerts").get("test").get("onsetStudy");
        assertEquals(6, study.get("freshBefore").asInt());
        assertEquals(1, study.get("matchedControl").get("freshBefore").asInt());
    }

    @Test void quietReviewKeepsNullAveragePrecisionAndSeparateCounts() {
        var raw = json.readTree("""
            {"alerts":{"test":{"calm_review":{"notifications_enabled":false,
              "low":{"joint":{"average_precision":null}},
              "queues":{"risk":{"non_hits":42,"missed_segments_found":5,"calm_before":3}}}}}}
            """);
        var review = FeaturePayload.convert(raw, market).required("alerts").required("test").required("calmReview");
        assertFalse(review.required("notificationsEnabled").asBoolean());
        assertTrue(review.required("low").required("joint").required("averagePrecision").isNull());
        var row = review.required("queues").required("risk");
        assertEquals(42, row.required("nonHits").asInt());
        assertEquals(5, row.required("missedSegmentsFound").asInt());
        assertEquals(3, row.required("calmBefore").asInt());
    }

    @Test void modelFieldsReconstructEquityInputsAndKeepRawValues() {
        var raw = json.readTree("""
            {"wind_code":"A.SH","measure":"close","value":"120.0","volatility_20":0.01,
             "momentum_20":-0.04,"downside_volatility_20":0.005,"macd_dif":-1.2,"rsi_14":40,
             "model_features":["momentum_scaled_20","volatility_20","rsi_14","downside_ratio_20","macd_scaled_dif"]}
            """);
        var view = FeaturePayload.convert(raw, market);
        assertEquals(-4., view.get("momentumScaled20").asDouble());
        assertEquals(0.5, view.get("downsideRatio20").asDouble());
        assertEquals(-1., view.get("macdScaledDif").asDouble(), 1e-12);
        assertEquals(-1.2, view.get("macdDif").asDouble());
        for (var field : view.get("modelFields")) assertTrue(view.get(field.asString()).isNumber());
        var floor = json.readTree(raw.toString().replace("0.01", "0.0"));
        assertEquals(-400., FeaturePayload.convert(floor, market).get("momentumScaled20").asDouble());
        var missing = json.readTree(raw.toString().replace("macd_dif", "no_dif"));
        assertThrows(IllegalStateException.class, () -> FeaturePayload.convert(missing, market));
    }

    @Test void retainKnownAvailabilityWithoutReinterpretingTheBusinessDate() {
        var view = FeaturePayload.convert(json.readTree("""
            {"wind_code":"B.SH","measure":"yield","trade_date":"2026-04-24","unit":"percent",
             "source_available_at":"2026-04-25T05:30:00Z","available_at":"2026-04-26T07:00:00Z",
             "written_at":"2026-12-23 08:55:00.000","window_status":"ok","sample_count":20}
            """), market);
        assertEquals("2026-04-24", view.get("tradeDate").asString());
        assertEquals("2026-04-25T05:30:00Z", view.get("sourceAvailableAt").asString());
        assertEquals("2026-04-26T07:00:00Z", view.get("availableAt").asString());
        assertEquals("2026-12-23T08:55:00Z", view.get("writtenAt").asString());
        assertEquals("ok", view.get("qualityStatus").asString());
        assertEquals("7", view.get("assetId").asString());
    }

    @Test void rejectMixedBatchesAmbiguousAliasesAndSimulatedOrUnmappedData() {
        for (var row : List.of("{\"batch_id\":\"" + OTHER + "\"}", "{\"simulated\":true}",
                "{\"event_id\":1,\"eventId\":2}", "{\"wind_code\":\"C.SH\",\"measure\":\"close\"}",
                "{\"wind_code\":\"A.SH\",\"measure\":\"close\",\"asset_id\":\"7\"}"))
            assertThrows(IllegalStateException.class, () -> FeaturePayload.convert(json.readTree(row), market));
    }

    @Test void projectionsRespectCurrentBatchEvenWhenRedisHasSeveralAndDictionaryChanges() throws Exception {
        var contents = new AtomicReference<>(SUMMARY);
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/data/assets/summary", exchange -> {
            try (exchange) {
                byte[] body = contents.get().getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
            }
        });
        server.start();
        var directory = new MarketDirectory(json, URI.create("http://127.0.0.1:" + server.getAddress().getPort()));
        var stream = mock(MarketApi.class);
        var api = new FeatureApi(8081, json, directory, stream, null, null);
        try {
            var data = json.readTree("""
                [{"batch_id":"%s","wind_code":"A.SH","measure":"close"},
                 {"batch_id":"%s","wind_code":"B.SH","measure":"yield"}]
                """.formatted(BATCH, OTHER));
            when(stream.latest()).thenReturn(new Projection.Snapshot("redis", data));
            assertEquals(1, api.latest(null).get("assets").size());
            assertEquals(ID, api.latest(BATCH).get("assets").get(0).get("assetId").asString());
            var sunday = LocalDate.of(2026, 4, 26);
            var prior = json.readTree("{\"trade_date\":\"2026-04-24\"}");
            when(stream.history(BATCH, "A.SH", "close", 1, sunday.plusDays(1))).thenReturn(List.of(prior));
            assertTrue(api.history(BATCH, ID, null, "close", sunday, null, 120).isEmpty());
            assertThrows(IllegalArgumentException.class,
                    () -> api.history(BATCH, ID, null, "close", sunday, sunday, 1));
            contents.set(SUMMARY.replace(BATCH, OTHER));
            var mismatch = assertThrows(ResponseStatusException.class, () -> api.latest(BATCH));
            assertEquals(409, mismatch.getStatusCode().value());
            assertEquals("7", api.latest(null).get("assets").get(0).get("assetId").asString());
            contents.set(SUMMARY.replace(BATCH, "c".repeat(64)));
            assertThrows(IllegalStateException.class, () -> api.latest(null));
            contents.set("{}");
            assertThrows(IllegalStateException.class, () -> api.latest(null));
        } finally {
            server.stop(0);
        }
        assertThrows(IllegalStateException.class, () -> api.latest(null));
    }
}
