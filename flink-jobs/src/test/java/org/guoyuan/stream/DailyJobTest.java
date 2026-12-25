package org.guoyuan.stream;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.apache.flink.api.common.eventtime.Watermark;
import org.apache.flink.api.common.eventtime.WatermarkOutput;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.windowing.assigners.TumblingEventTimeWindows;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

import static org.junit.jupiter.api.Assertions.*;

class DailyJobTest {
    private static List<Observation> prices() throws Exception {
        List<Observation> data = new ArrayList<>();
        for (int i = 0; i <= 20; i++) {
            Observation o = Replay.example(i, 0, LocalDate.of(2026, 1, 1).plusDays(i));
            o.value = String.valueOf(100 + i);
            o.available_at = o.trade_date + "T08:00:00Z";
            data.add(o);
        }
        return data;
    }

    private static Observation decode(Observation o) throws Exception {
        return Observation.parse(Observation.JSON.writeValueAsBytes(o), 0, 32);
    }

    @Test
    void turnoverSurvivesQuoteCorrectionAndRejectsConflicts() throws Exception {
        var first = prices().get(0);
        first.simulated = false;
        var t = new Observation.Turnover();
        t.trillion = "1.12345678901234567890";
        t.batch_id = "a".repeat(64);
        t.source_file_id = "b".repeat(64);
        t.source_sheet = "Sheet1";
        t.source_column = "B";
        t.source_row = 2;
        first.turnover = t;
        var correction = decode(first);
        correction.turnover = null;
        correction.revision++;
        correction.value = "101";
        assertEquals(t.trillion, Observation.resolve(first, correction).turnover.trillion);
        var conflict = decode(first);
        conflict.turnover.trillion = "2";
        assertThrows(IllegalArgumentException.class, () -> Observation.resolve(first, conflict));
    }

    @Test
    void marketIndicatorIsIndependentFromAssetIdentity() throws Exception {
        var indicator = new Observation();
        indicator.kind = "market_indicator";
        indicator.indicator_code = "commodity_futures_turnover";
        indicator.observation_date = "2026-10-09";
        indicator.value = "2.626090805505";
        indicator.unit = "万亿元";
        indicator.batch_id = "a".repeat(64);
        indicator.source_file_id = "b".repeat(64);
        indicator.source_row = 108;
        var decoded = decode(indicator);
        assertFalse(decoded.isAsset());
        assertEquals("2026-10-09", decoded.day());
        assertEquals("a".repeat(64) + "/indicator/commodity_futures_turnover", decoded.key());
        assertEquals(LocalDate.of(2026, 10, 9), Replay.boundary(decoded));
    }

    @Test
    void warmupAndSimpleReturns() throws Exception {
        var history = prices();
        var first = DailyFeatures.compute(history.subList(0, 1));
        assertNull(first.get("return_1d"));
        assertEquals("warmup", first.get("window_status"));
        var warm = DailyFeatures.compute(history.subList(0, 20));
        assertNull(warm.get("volatility_20"));
        assertEquals(109.5, warm.get("ma_20"));
        var row = DailyFeatures.compute(history);
        assertEquals(1.0/119, (double) row.get("return_1d"), 1e-14);
        assertEquals(0.2, (double) row.get("momentum_20"), 1e-14);
        assertEquals(-5.0/115, (double) row.get("reversal_5"), 1e-14);
        assertEquals(120.0/110.5 - 1, row.get("trend_20"));
        assertEquals(1, row.get("breakout"));
        assertEquals(20, row.get("sample_count"));
        assertEquals("2026-01-21T08:00:00Z", row.get("available_at"));
        assertEquals(0.0004964258267321301, (double) row.get("volatility_20"), 1e-14);
        FrozenModel.labelExample(row);
        assertEquals("进攻", row.get("state_name"));
        history.get(10).available_at = null;
        assertNull(DailyFeatures.compute(history).get("available_at"));
    }

    @Test
    void signedPriceDoesNotBridgeAChange() throws Exception {
        var history = prices();
        history.get(5).value = "-13.1";
        var row = DailyFeatures.compute(history);
        assertEquals("nonpositive_price", row.get("window_status"));
        assertEquals(18, row.get("sample_count"));
        assertNull(row.get("volatility_20"));
        assertNull(row.get("trend_20"));
        assertNotNull(row.get("return_1d"));
        history.get(20).value = "0";
        assertNull(DailyFeatures.compute(history).get("return_1d"));
    }

    @Test
    void yieldsUseDecimalBpAndSampleVariance() throws Exception {
        var history = prices();
        for (Observation o : history) {
            o.measure = "yield";
            o.unit = "percent";
            o.value = "1.7473";
        }
        history.get(20).value = "1.7373";
        var row = DailyFeatures.compute(history);
        assertEquals("bp", row.get("change_unit"));
        assertEquals(-1., row.get("yield_change_1d_bp"));
        assertEquals(-1., row.get("momentum_20"));
        assertEquals(-1., row.get("drawdown_20"));
        assertEquals(Math.sqrt(0.05), (double) row.get("volatility_20"), 1e-12);
        assertNull(row.get("return_1d"));
        assertNull(row.get("ma_20"));
    }

    @Test
    void duplicateAndRevisionRules() throws Exception {
        Observation a = prices().get(0);
        Observation b = decode(a);
        assertSame(a, Observation.resolve(a, b));
        assertSame(a, Observation.resolve(b, a));
        b.value = "120.00";
        assertThrows(IllegalArgumentException.class, () -> Observation.resolve(a, b));
        b.revision = 1;
        assertSame(b, Observation.resolve(a, b));
        assertSame(b, Observation.resolve(b, a));
    }

    @Test
    void rejectMalformedContracts() throws Exception {
        var o = prices().get(0);
        assertEquals(32, decode(o).offset);
        o.unit = "percent";
        assertThrows(IllegalArgumentException.class, () -> decode(o));
        o.measure = "yield";
        assertNotNull(decode(o));
        o.value = "12.0000000000001";
        assertThrows(IllegalArgumentException.class, () -> decode(o));
        o.value = "NaN";
        assertThrows(IllegalArgumentException.class, () -> decode(o));
        o.value = "1";
        o.wind_code = "../file";
        assertThrows(IllegalArgumentException.class, () -> decode(o));
        assertThrows(IllegalArgumentException.class, () -> Observation.parse(
                Observation.JSON.writeValueAsBytes(o), 1, 4));
    }

    @Test
    void onlySealsAdvanceTimeAndIncludeFinalDay() throws Exception {
        var generator = new DailyJob.Seals();
        var marks = new ArrayList<Long>();
        WatermarkOutput output = new WatermarkOutput() {
            public void emitWatermark(Watermark w) { marks.add(w.getTimestamp()); }
            public void markIdle() {}
            public void markActive() {}
        };
        var trade = prices().get(0);
        generator.onEvent(trade, trade.timestamp(), output);
        generator.onPeriodicEmit(output);
        assertTrue(marks.isEmpty());
        var seal = new Observation();
        seal.seal = trade.trade_date;
        generator.onEvent(decode(seal), seal.timestamp(), output);
        assertEquals(List.of(LocalDate.of(2026, 1, 2).toEpochDay() * 86_400_000L - 1), marks);
    }

    @Test
    void modelIdentityAndFrozenPrediction(@TempDir Path folder) throws Exception {
        String text = """
            {"algorithm":"daily-pca-kmeans-v1","feature_version":"guoyuan-daily-v1","wind_code":"EXAMPLE.1",
             "measure":"close","unit":"index_points","features":["momentum_20"],"mean":[0],"scale":[0.2],
             "axes":[[-1]],"centers":[[1],[0],[-1]],"profiles":[{"name":"A"},{"name":"B"},{"name":"C"}],
             "volatility_95":0.1,"train_end":"2025-12-31"}
            """;
        String version = Replay.hash(text);
        Path file = folder.resolve(version + ".json");
        Files.writeString(file, text);
        var model = new FrozenModel(folder, version);
        var row = DailyFeatures.compute(prices());
        model.apply(row);
        assertEquals("C", row.get("state_name"));
        assertEquals("B", row.get("runner_up_name"));
        assertArrayEquals(new String[]{"momentum_20"}, (String[]) row.get("model_features"));
        assertEquals(1., (double) row.get("distance_margin_sq"), 1e-12);
        assertEquals(1., ((double[]) row.get("feature_contributions"))[0], 1e-12);
        assertEquals(0., (double) row.get("distance"), 1e-12);
        assertEquals(version, row.get("model_version"));
        var training = DailyFeatures.compute(prices());
        training.put("trade_date", "2025-12-31");
        model.apply(training);
        assertNull(training.get("state"));
        row.put("unit", "other");
        assertThrows(IllegalArgumentException.class, () -> model.apply(row));
        Files.writeString(file, text + " ");
        assertThrows(IllegalArgumentException.class, () -> new FrozenModel(folder, version));
    }

    private static String equityModelFile(Path folder) throws Exception {
        String text = """
            {"algorithm":"daily-pca-kmeans-v1","feature_version":"guoyuan-daily-v1","wind_code":"EXAMPLE.1",
             "input_version":"guoyuan-equity-inputs-v1","measure":"close","unit":"index_points",
             "features":["momentum_scaled_20","volatility_20","rsi_14","downside_ratio_20","macd_scaled_dif"],
             "mean":[0,0,0,0,0],"scale":[1,1,50,1,1],"axes":[[1,0,0,0,0],[0,0,0,0,1]],
             "centers":[[-2,-1],[0,0],[2,1]],"profiles":[{"name":"A"},{"name":"B"},{"name":"C"}],
             "volatility_95":0.1,"train_end":"2025-12-31"}
            """;
        String version = Replay.hash(text);
        Files.writeString(folder.resolve(version + ".json"), text);
        return version;
    }

    @Test
    void equityModelUsesScaledInputsWithFloorAndReportsContributions(@TempDir Path folder) throws Exception {
        String version = equityModelFile(folder);
        var model = new FrozenModel(folder, version);
        var row = DailyFeatures.compute(prices());
        row.put("momentum_20", -0.0002);
        row.put("volatility_20", 0.);
        row.put("downside_volatility_20", 0.);
        row.put("macd_dif", -0.012);
        row.put("rsi_14", 50.);
        assertThrows(IllegalArgumentException.class, () -> model.apply(row));
        row.put("indicator_version", Indicators.VERSION);
        row.put("indicator_samples", 26);
        model.apply(row);
        assertEquals("A", row.get("state_name"));
        assertEquals(0., (double) row.get("distance"), 1e-12);
        assertArrayEquals(new double[]{4,0,0,0,1}, (double[]) row.get("feature_contributions"), 1e-12);
        assertEquals(-0.012, row.get("macd_dif"));
    }

    @Test @Timeout(60)
    void partialReplayWarmsEquityIndicatorsBeforeScoringAndKeepsPriorRisk(@TempDir Path folder) throws Exception {
        var version = equityModelFile(folder);
        var input = new ArrayList<Observation>();
        for (int i = 0; i < 30; i++) {
            var o = Replay.example(i, 0, LocalDate.of(2026, 1, 1).plusDays(i));
            o.simulated = false;
            o.model_version = version;
            input.add(decode(o));
            if (i == 25) input.add(decode(o)); // Same-day duplicate cannot advance technical warm-up.
            var seal = new Observation();
            seal.seal = o.trade_date;
            input.add(decode(seal));
        }
        var env = StreamExecutionEnvironment.createLocalEnvironment(1);
        var marks = WatermarkStrategy.<Observation>forGenerator(ctx -> new DailyJob.Seals())
                .withTimestampAssigner((o, ignored) -> o.timestamp());
        var daily = env.fromData(input, TypeInformation.of(Observation.class)).assignTimestampsAndWatermarks(marks)
                .filter(Observation::isAsset).keyBy(Observation::key)
                .window(TumblingEventTimeWindows.of(Duration.ofDays(1))).reduce(Observation::resolve)
                .keyBy(Observation::key).process(new Rolling(folder.toString()));
        var decisions = daily.getSideOutput(DailyJob.RISK).executeAndCollect(31);
        assertEquals(5, decisions.size());
        for (int i = 0; i < decisions.size(); i++) {
            var risk = Observation.JSON.readTree(decisions.get(i));
            assertEquals("2026-01-" + (26 + i), risk.required("trade_date").asText());
            assertEquals(10, risk.required("prior").size());
            assertEquals(version, risk.required("model_version").asText());
        }
    }

    @Test
    void replayResumesAfterSealButRetriesPartialDay(@TempDir Path folder) throws Exception {
        var partial = prices().get(0);
        assertEquals(LocalDate.MIN, Replay.boundary(null));
        assertEquals(LocalDate.parse("2026-01-01"), Replay.boundary(partial));
        var sealed = new Observation();
        sealed.seal = "2026-01-01";
        assertEquals(LocalDate.parse("2026-01-02"), Replay.boundary(sealed));
        var content = folder.resolve("observations.ndjson");
        Files.writeString(content, "market");
        Files.writeString(folder.resolve("input.json"), "{\"sha256\":\"" + Replay.hash("market") + "\"}");
        assertEquals(Replay.hash("market"), Replay.fingerprint(content));
        Files.writeString(content, "altered");
        assertThrows(IllegalArgumentException.class, () -> Replay.fingerprint(content));
    }

    @Test
    void barrierWaitsForFullBatchesAndNeverOvertakesAFailedWrite() throws Exception {
        var seen = new CopyOnWriteArrayList<String>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", e -> {
            seen.add(new String(e.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            e.sendResponseHeaders(seen.size() == 1 ? 500 : 200, -1);
            e.close();
        });
        server.start();
        var uri = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        try (var writer = new ClickHouseSink.Writer(uri, "test-only", "daily")) {
            for (int i = 0; i < 2048; i++) writer.write("{\"x\":" + i + "}", null);
            writer.write("{\"x\":2048}", null);
            assertThrows(IOException.class, () -> writer.flush(false));
            assertEquals(1, seen.size());
            writer.flush(false);
            writer.flush(true);
            assertEquals(3, seen.size());
            assertEquals(seen.get(0), seen.get(1));
            assertEquals(2049, seen.get(0).lines().count());
            assertTrue(seen.get(2).endsWith("{\"x\":2048}\n"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void failedWriteIsNotAcknowledgedOrLost() throws Exception {
        var seen = new CopyOnWriteArrayList<String>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", e -> {
            seen.add(new String(e.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            e.sendResponseHeaders(seen.size() == 1 ? 503 : 200, -1);
            e.close();
        });
        server.start();
        var uri = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        try (var writer = new ClickHouseSink.Writer(uri, "test-only", "daily")) {
            writer.write("{\"x\":1}", null);
            assertThrows(IOException.class, () -> writer.flush(false));
            writer.flush(false);
            writer.flush(true);
            assertEquals(2, seen.size());
            assertEquals("INSERT INTO guoyuan.daily FORMAT JSONEachRow\n{\"x\":1}\n", seen.get(0));
            assertEquals(seen.get(0), seen.get(1));
        } finally {
            server.stop(0);
        }
    }
}
