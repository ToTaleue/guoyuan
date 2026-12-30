package org.guoyuan.stream;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.windowing.assigners.TumblingEventTimeWindows;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

import static org.guoyuan.stream.DailyJobTest.decode;
import static org.guoyuan.stream.DailyJobTest.prices;
import static org.junit.jupiter.api.Assertions.*;

class EquityReplayTest {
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
}
