package org.guoyuan.stream;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class DailyInsertTest {
    @Test
    void compactUsesDeclaredTypesAndDefaults() throws Exception {
        var row = new HashMap<String, Object>();
        row.put("trade_date", "1900-01-01");
        row.put("display_name", "中文\"\\\t\n\u0001");
        row.put("value", "-123456789012.123456789012");
        row.put("revision", new java.math.BigInteger("18446744073709551615"));
        row.put("simulated", false);
        row.put("breakout", -1);
        row.put("feature_calc_ns", Long.MAX_VALUE);
        row.put("producer_ms", -42L);
        row.put("volatility_20", Double.NaN);
        row.put("separation", Double.NEGATIVE_INFINITY);
        row.put("model_features", new String[]{"\n中文", "\""});
        row.put("feature_contributions", new double[]{1.5, Double.POSITIVE_INFINITY});
        JsonNode json = Observation.JSON.readTree(DailyInsert.encode(row));
        assertEquals(DailyInsert.COLUMNS.size(), json.size());
        assertEquals("1900-01-01", column(json, "trade_date").textValue());
        assertEquals(row.get("display_name"), column(json, "display_name").textValue());
        assertEquals(row.get("value"), column(json, "value").textValue());
        assertEquals(row.get("revision"), column(json, "revision").bigIntegerValue());
        assertEquals(-42L, column(json, "producer_ms").longValue());
        assertEquals(Long.MAX_VALUE, column(json, "feature_calc_ns").longValue());
        assertEquals(-1, column(json, "breakout").intValue());
        assertTrue(column(json, "simulated").isBoolean());
        assertFalse(column(json, "simulated").booleanValue());
        assertEquals("NaN", column(json, "volatility_20").textValue());
        assertEquals("-Infinity", column(json, "separation").textValue());
        assertTrue(column(json, "return_1d").isNull());
        assertTrue(column(json, "event_types").isArray());
        assertTrue(column(json, "event_types").isEmpty());
        assertEquals("regime_switch", column(Observation.JSON.readTree(DailyInsert.encode(
                java.util.Map.of("event_types", List.of("regime_switch")))), "event_types").get(0).textValue());
        assertEquals("\n中文", column(json, "model_features").get(0).textValue());
        assertEquals(1.5, column(json, "feature_contributions").get(0).doubleValue());
        assertEquals("Infinity", column(json, "feature_contributions").get(1).textValue());
        assertFalse(DailyInsert.COLUMNS.contains("written_at"));
    }

    @ParameterizedTest
    @ValueSource(ints = {-1, 0, 1, 2})
    void concurrentFlushWaitsForAllAndRetriesOnlyFailedBytes(int failed) throws Exception {
        var received = new CountDownLatch(3);
        var submitted = new CountDownLatch(1);
        var releaseFirst = new CountDownLatch(1);
        var completedOther = new CountDownLatch(2);
        var seen = new CopyOnWriteArrayList<String>();
        var tasks = Executors.newCachedThreadPool();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(tasks);
        server.createContext("/", exchange -> {
            try (exchange) {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                int id = body.charAt(body.length() - 3) - '0';
                boolean retry = seen.contains(body);
                seen.add(body);
                received.countDown();
                if (!retry) {
                    try {
                        var release = id == 0 ? releaseFirst : submitted;
                        if (!release.await(5, TimeUnit.SECONDS)) throw new IOException("Request stuck");
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new IOException(interrupted);
                    }
                }
                exchange.sendResponseHeaders(id == failed && !retry ? 500 : 200, -1);
                if (id != 0 && !retry) completedOther.countDown();
            }
        });
        server.start();
        var uri = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        String batch = "a".repeat(64);
        try (var writer = new ClickHouseSink.Writer(uri, "test-only", "daily", batch, 1, true, 3)) {
            // Submit the three rows from a single mailbox thread, then let the other responses overtake the first.
            var flush = tasks.submit(() -> {
                for (int id = 0; id < 3; id++) writer.write("[" + id + "]", null);
                submitted.countDown();
                if (failed != -1) assertThrows(IOException.class, () -> writer.flush(false));
                writer.flush(true);
                return null;
            });
            assertTrue(received.await(5, TimeUnit.SECONDS));
            assertTrue(completedOther.await(5, TimeUnit.SECONDS));
            assertFalse(flush.isDone());
            releaseFirst.countDown();
            flush.get(5, TimeUnit.SECONDS);
            String header = "INSERT INTO guoyuan_data.flink_input_daily (result_batch_id,"
                    + String.join(",", DailyInsert.COLUMNS) + ") FORMAT JSONCompactEachRow\n";
            for (int id = 0; id < 3; id++) {
                String expected = header + "[\"" + batch + "\"," + id + "]\n";
                assertEquals(id == failed ? 2 : 1, seen.stream().filter(expected::equals).count());
            }
        } finally {
            releaseFirst.countDown();
            server.stop(0);
            tasks.shutdownNow();
        }
    }

    private static JsonNode column(JsonNode row, String name) {
        return row.get(DailyInsert.COLUMNS.indexOf(name));
    }
}
