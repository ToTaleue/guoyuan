package com.guoyuan.market.data;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabase;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.util.UriComponentsBuilder;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class HistoricalDataApiTest {

    private static final String DAILY_BATCH = "a".repeat(64);
    private static final String CALENDAR_BATCH = "b".repeat(64);
    private static final String RELEASE_ID = "c".repeat(64);
    private static final String POINT_ON_APRIL_29 = """
            {"data":[{"tradeDate":"2026-04-29","value":"4810.3468","sourceFileId":"market-source","sourceLine":99}]}
            """;
    private static final String POINT_ON_APRIL_30 = """
            {"data":[{"tradeDate":"2026-04-30","value":"4807.3069","sourceFileId":"market-source","sourceLine":100}]}
            """;

    private EmbeddedDatabase catalogDatabase;
    private HttpServer clickhouse;
    private MockMvc api;

    @BeforeEach
    void setUp() throws IOException {
        catalogDatabase = new EmbeddedDatabaseBuilder().generateUniqueName(true)
                .setType(EmbeddedDatabaseType.H2).addScript("historical-data.sql").build();
        clickhouse = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        clickhouse.start();
        var mysql = JdbcClient.create(catalogDatabase);
        var catalog = new AssetCatalog(mysql);
        var warehouse = new WarehouseQuery("http://127.0.0.1:" + clickhouse.getAddress().getPort(),
                "market_test", "fixture", "fixture");
        api = MockMvcBuilders.standaloneSetup(
                new HistoricalPricesController(catalog, new DailyPrices(warehouse), "http://metadata.test"),
                new CalendarController(mysql, catalog, warehouse, "http://metadata.test")).build();
    }

    @AfterEach
    void tearDown() {
        if (clickhouse != null) {
            clickhouse.stop(0);
        }
        if (catalogDatabase != null) {
            catalogDatabase.shutdown();
        }
    }

    @Test
    void adjacentDailyRangesReturnTheirOwnPointsWithoutRepeatingTheBoundary() throws Exception {
        respondToWarehouse(Map.of(
                dailyQuery("2026-04-29", "2026-04-29"), POINT_ON_APRIL_29,
                dailyQuery("2026-04-30", "2026-04-30"), POINT_ON_APRIL_30));

        api.perform(get("/api/data/assets/1/daily")
                        .param("from", "2026-04-30").param("to", "2026-05-01").param("batchId", DAILY_BATCH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.assetId").value("1"))
                .andExpect(jsonPath("$.batchId").value(DAILY_BATCH))
                .andExpect(jsonPath("$.from").value("2026-04-30"))
                .andExpect(jsonPath("$.to").value("2026-05-01"))
                .andExpect(jsonPath("$.points.length()").value(1))
                .andExpect(jsonPath("$.points[0].tradeDate").value("2026-04-30"))
                .andExpect(jsonPath("$.points[0].value").value(4807.3069))
                .andExpect(jsonPath("$.points[0].sourceLine").value(100));

        api.perform(get("/api/data/assets/1/daily")
                        .param("from", "2026-04-29").param("to", "2026-04-30").param("batchId", DAILY_BATCH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.points.length()").value(1))
                .andExpect(jsonPath("$.points[0].tradeDate").value("2026-04-29"));
    }

    @Test
    void rangeWithoutTradingDaysReturnsAnEmptySeries() throws Exception {
        respondToWarehouse(Map.of(dailyQuery("2026-04-25", "2026-04-26"), "{\"data\":[]}"));

        api.perform(get("/api/data/assets/1/daily").param("from", "2026-04-25").param("to", "2026-04-27"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.points").isEmpty());
    }

    @Test
    void dailyRangeWithOnlyOneBoundaryIsRejected() throws Exception {
        api.perform(get("/api/data/assets/1/daily").param("from", "2026-04-30"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void loadingMoreHistoryWithAStaleBatchRequiresARefresh() throws Exception {
        api.perform(get("/api/data/assets/1/daily")
                        .param("from", "2026-04-29").param("to", "2026-04-30").param("batchId", "d".repeat(64)))
                .andExpect(status().isConflict());
    }

    @Test
    void calendarDayShowsItsReleaseAndCanLocateTheSourceRow() throws Exception {
        respondToWarehouse(Map.of(
                Map.of("param_batch", CALENDAR_BATCH, "param_date", "2026-04-09"), """
                        {"data":[{"releaseId":"%s","clock":34200,"seriesId":"101","regionCode":156,
                          "actualValue":"0.7","actualStatus":"numeric"}]}
                        """.formatted(RELEASE_ID),
                Map.of("param_batchId", CALENDAR_BATCH, "param_releaseId", RELEASE_ID), """
                        {"data":[{"sourceId":"calendar-source","sheet":"发布记录","row":42}]}
                        """));

        api.perform(get("/api/data/calendar").param("date", "2026-04-09"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.date").value("2026-04-09"))
                .andExpect(jsonPath("$.batchId").value(CALENDAR_BATCH))
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].release.releaseId").value(RELEASE_ID))
                .andExpect(jsonPath("$.events[0].release.actualValue").value(0.7))
                .andExpect(jsonPath("$.events[0].definition.name").value("消费者价格指数"));

        api.perform(get("/api/data/calendar/{releaseId}/source", RELEASE_ID).param("batchId", CALENDAR_BATCH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.sourceId").value("calendar-source"))
                .andExpect(jsonPath("$.sheet").value("发布记录"))
                .andExpect(jsonPath("$.row").value(42));
    }

    @Test
    void calendarSourceFromAnotherBatchIsNotFound() throws Exception {
        api.perform(get("/api/data/calendar/{releaseId}/source", RELEASE_ID).param("batchId", DAILY_BATCH))
                .andExpect(status().isNotFound());
    }

    private static Map<String, String> dailyQuery(String from, String through) {
        return Map.of("param_assetId", "1", "param_measure", "close", "param_batchId", DAILY_BATCH,
                "param_from", from, "param_through", through);
    }

    private void respondToWarehouse(Map<Map<String, String>, String> responses) {
        clickhouse.createContext("/", request -> {
            try (request) {
                request.getRequestBody().readAllBytes();
                var parameters = UriComponentsBuilder.fromUri(request.getRequestURI()).build()
                        .getQueryParams().toSingleValueMap();
                String json = responses.get(parameters);
                if (!request.getRequestMethod().equals("POST") || json == null) {
                    request.sendResponseHeaders(400, -1);
                    return;
                }
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                request.getResponseHeaders().set("Content-Type", "application/json");
                request.sendResponseHeaders(200, bytes.length);
                request.getResponseBody().write(bytes);
            }
        });
    }
}
