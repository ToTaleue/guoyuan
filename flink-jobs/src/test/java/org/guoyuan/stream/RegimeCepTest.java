package org.guoyuan.stream;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.guoyuan.stream.RegimeCep.Signal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import static org.junit.jupiter.api.Assertions.*;

class RegimeCepTest {
    @Test void onlyPrimitiveFieldsSeedAMatch() throws Exception {
        var rules = PatternState.Rules.from(Map.of());
        var row = new HashMap<String, Object>();
        row.put("event_types", List.of("shock_then_switch"));
        row.put("cep_start", "2024-01-02");
        row.put("state_name", "A");
        row.put("window_status", "ok");
        assertFalse(Signal.from(row, rules).transition);
        assertFalse(Signal.from(row, rules).shock);
        row.put("anomaly_z_20", -rules.z());
        row.put("previous_state_name", "B");
        assertTrue(Signal.from(row, rules).shock);
        assertTrue(Signal.from(row, rules).transition);
        row.put("window_status", "warmup");
        assertFalse(Signal.from(row, rules).valid);
        assertThrows(IllegalArgumentException.class, () -> RegimeCep.pattern(0));
        assertThrows(IllegalArgumentException.class, () -> RegimeCep.pattern(61));
        for (int n : List.of(1, 2, 3, 60)) assertNotNull(RegimeCep.pattern(n));
    }

    private static Signal point(String code, int step, char kind) {
        Signal s = new Signal();
        s.batch = "batch";
        s.code = code;
        s.measure = "close";
        s.day = LocalDate.of(2025, 1, 2).plusDays(step * 4L).toString();
        s.valid = kind != 'x';
        s.shock = kind == 'S' || kind == 'B';
        s.transition = kind == 'T' || kind == 'B';
        s.score = -4;
        s.ruleId = "rules";
        s.eventId = code + step;
        return s;
    }

    @Test @Timeout(60)
    void nativePatternCountsTradingObservationsAndConsumesOnlyTheLatestShock() throws Exception {
        var env = StreamExecutionEnvironment.createLocalEnvironment(1);
        var input = new ArrayList<Signal>();
        var streams = Map.of("same", "B...", "adjacent", "STT.", "edge", "S..T",
                "expired", "S...T", "gap", "SxT.", "latest", "S.ST", "overlap", "SBT");
        for (int i = 0; i < 5; i++) {
            for (var entry : streams.entrySet()) {
                if (i < entry.getValue().length()) input.add(point(entry.getKey(), i, entry.getValue().charAt(i)));
            }
        }
        var source = env.fromData(input, org.apache.flink.api.common.typeinfo.TypeInformation.of(Signal.class))
                .assignTimestampsAndWatermarks(WatermarkStrategy.<Signal>forMonotonousTimestamps()
                        .withTimestampAssigner((s, previous) -> LocalDate.parse(s.day).toEpochDay() * 86400000L));
        var matches = RegimeCep.matches(source, 3).executeAndCollect(20);
        var actual = new HashMap<String, Integer>();
        for (String match : matches) {
            var row = Observation.JSON.readTree(match);
            assertNull(actual.put(row.get("event_id").asText(), row.get("gap").asInt()));
        }
        assertEquals(Map.of("adjacent1", 1, "edge3", 3, "latest3", 1, "overlap1", 1, "overlap2", 1), actual);
    }
}
