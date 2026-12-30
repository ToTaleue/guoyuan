package org.guoyuan.features;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class WarehouseTest {
    @Test
    void parameterizedHistoryAndReadOnlyLatest() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicInteger calls = new AtomicInteger();
        server.createContext("/", exchange -> {
            String query = exchange.getRequestURI().getQuery();
            String sql = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            boolean valid = "stream_reader".equals(exchange.getRequestHeaders().getFirst("X-ClickHouse-User"))
                    && query.contains("readonly=1") && sql.contains("guoyuan.daily FINAL");
            int call = calls.getAndIncrement();
            if (call == 0) {
                valid &= sql.contains("max(trade_date) AS last_date") && sql.contains("guoyuan.late FINAL")
                        && sql.contains("count() AS observations") && sql.contains("GROUP BY")
                        && sql.contains("batch_id, wind_code, measure, trade_date) IN");
            } else if (call == 1) {
                valid &= sql.contains("{asset:String}") && !sql.contains("000300.SH") &&
                        query.contains("param_asset=000300.SH") && query.contains("param_size=20") &&
                        query.contains("param_before=2026-05-01");
            } else if (call == 2) {
                valid &= sql.contains("trade_date BETWEEN {from:Date32} AND {to:Date32}")
                        && sql.contains("NOT simulated") && query.contains("param_from=2026-03-02")
                        && query.contains("param_to=2026-04-30");
            } else {
                valid &= sql.contains("NOT simulated") && sql.contains("trade_date > model_train_end")
                        && sql.contains("trade_date <= {to:Date32}") && sql.contains("dense_rank()")
                        && query.contains("param_lookback=5") && query.contains("param_minimum=20");
            }
            byte[] bytes = "{\"value\":\"1.200000000000\"}\n".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(valid ? 200 : 400, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
        var warehouse = new Warehouse(new ObjectMapper(),
                URI.create("http://127.0.0.1:" + server.getAddress().getPort()), "test-only");
        try {
            assertEquals("1.200000000000", warehouse.latest().getFirst().get("value").asString());
            assertEquals(1, warehouse.history("a".repeat(64), "000300.SH", "close", 20,
                    LocalDate.of(2026, 5, 1)).size());
            assertEquals(1, warehouse.states("a".repeat(64), LocalDate.of(2026, 3, 2), LocalDate.of(2026, 4, 30)).size());
            assertEquals(1, warehouse.shockRows("a".repeat(64), LocalDate.of(2026, 3, 2),
                    LocalDate.of(2026, 4, 30)).size());
            assertEquals(4, calls.get());
        } finally {
            server.stop(0);
        }
        assertThrows(IllegalStateException.class, warehouse::latest);
    }

    @Test
    void publishedReadsFollowThePublicationAndKeepMutableNodesIsolated() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var publication = new AtomicReference<>("first");
        var payloadReads = new AtomicInteger();
        server.createContext("/", exchange -> {
            String sql = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            String response;
            if (sql.contains("feature_result_publication")) {
                response = "{\"result_batch_id\":\"" + publication.get() + "\"}\n";
            } else {
                payloadReads.incrementAndGet();
                response = "{\"value\":\"" + publication.get() + "\"}\n";
            }
            byte[] bytes = response.getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
        var db = new Warehouse(new ObjectMapper(),
                URI.create("http://127.0.0.1:" + server.getAddress().getPort()), "test-only", true, true);
        var batch = "a".repeat(64);
        var before = LocalDate.of(2026, 5, 1);
        try {
            var row = db.history(batch, "000300.SH", "close", 20, before).getFirst();
            ((tools.jackson.databind.node.ObjectNode) row).put("value", "mutated");
            assertEquals("first", db.history(batch, "000300.SH", "close", 20, before).getFirst().get("value").asString());
            assertEquals(1, payloadReads.get());
            publication.set("second");
            assertEquals("second", db.history(batch, "000300.SH", "close", 20, before).getFirst().get("value").asString());
            assertEquals(2, payloadReads.get());
        } finally {
            server.stop(0);
        }
    }

    @Test
    void rejectsUnexpectedKeysAndUnboundedQueries() {
        var db = new Warehouse(new ObjectMapper(), URI.create("http://127.0.0.1:1/"), "test-only");
        var batch = "a".repeat(64);
        var before = LocalDate.of(2026, 5, 1);
        assertThrows(IllegalArgumentException.class, () -> db.history(batch, "A' OR 1", "close", 10, before));
        assertThrows(IllegalArgumentException.class, () -> db.history("empty", "X", "close", 10, before));
        assertThrows(IllegalArgumentException.class, () -> db.history(batch, "X", "bad", 10, before));
        assertThrows(IllegalArgumentException.class, () -> db.history(batch, "X", "yield", 0, before));
        assertThrows(IllegalArgumentException.class, () -> db.history(batch, "X", "yield", 601, before));
        assertThrows(IllegalArgumentException.class, () -> db.groups("not-batch", 20, before, false));
        assertThrows(IllegalArgumentException.class, () -> db.groups(batch, 0, before, true));
        assertThrows(IllegalArgumentException.class, () -> db.events(batch, "X' OR 1", 1, before, ""));
        assertThrows(IllegalArgumentException.class, () -> db.events(batch, "", 10, before, "unknown"));
        assertThrows(IllegalArgumentException.class, () -> db.events(batch, "", 101, before, ""));
        assertThrows(IllegalArgumentException.class, () -> db.states(batch, before, before.minusDays(1)));
        assertThrows(IllegalArgumentException.class, () -> db.states(batch, before.minusDays(60), before));
        assertThrows(IllegalArgumentException.class, () -> db.shockRows(batch, before.minusDays(60), before));
        assertThrows(IllegalArgumentException.class, () -> db.shockRows(batch, before, before.minusDays(1)));
        assertThrows(IllegalArgumentException.class, () -> db.shockRows("wrong", before, before));
    }
}
