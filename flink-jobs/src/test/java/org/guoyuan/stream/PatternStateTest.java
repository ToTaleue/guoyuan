package org.guoyuan.stream;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class PatternStateTest {
    private final PatternState history = new PatternState();
    private int day;

    private Map<String, Object> tick(String state, boolean shock) throws Exception {
        var changes = new ArrayList<Double>();
        for (int i = 0; i < 20; i++) changes.add(i % 2 == 0 ? 1d : -1d);
        if (shock) changes.set(19, -4d);
        var row = new HashMap<String, Object>();
        row.put("batch_id", "batch");
        row.put("wind_code", "X");
        row.put("measure", "close");
        row.put("trade_date", LocalDate.of(2026, 1, 1).plusDays(day++).toString());
        row.put("state_name", state);
        row.put("volatility_20", DailyFeatures.std(changes));
        history.update(row, changes, PatternState.Rules.from(Map.of()));
        return row;
    }

    @Test void oneShockIsMatchedAtMostOnceAndNeverOnItsOwnDay() throws Exception {
        tick("进攻", false);
        tick("进攻", false);
        var first = tick("防御", true);
        assertEquals(List.of("shock_down"), first.get("event_types"));
        assertTrue((double) first.get("anomaly_z_20") < -3);
        var next = tick("防御", false);
        assertEquals(List.of("regime_switch","shock_then_switch"), next.get("event_types"));
        assertEquals("进攻", next.get("previous_state_name"));
        assertEquals(first.get("trade_date"), next.get("cep_start"));
        assertEquals(first.get("trade_date"), next.get("switch_start"));
        assertEquals(64, next.get("event_id").toString().length());
        tick("进攻", false);
        assertEquals(List.of("regime_switch"), tick("进攻", false).get("event_types"));
        tick("震荡", false);
        assertEquals(List.of("shock_down","regime_switch"), tick("震荡", true).get("event_types"));
    }

    @Test void expireOnSixthObservationOrMissingPrediction() throws Exception {
        tick("A", false);
        tick("A", false);
        tick("A", true);
        for (int i = 0; i < 4; i++) tick("A", false);
        tick("B", false);
        assertEquals(List.of("regime_switch"), tick("B", false).get("event_types"));
        tick("B", true);
        tick(null, false);
        tick("A", false);
        assertNull(tick("A", false).get("event_id"));
        tick("B", false);
        assertNull(tick("A", false).get("event_id"));
    }

    @Test void configuredBoundariesAndInvalidRules() throws Exception {
        tick("A", false);
        tick("A", false);
        tick("A", true);
        for (int i = 0; i < 3; i++) tick("A", false);
        tick("B", false);
        assertNotNull(tick("B", false).get("cep_start"));
        for (var options : List.of(Map.of("EVENT_Z", "NaN"), Map.of("EVENT_CONFIRM", "0"),
                Map.of("EVENT_HORIZON", "99"))) {
            assertThrows(IllegalArgumentException.class, () -> PatternState.Rules.from(options));
        }
        var modified = PatternState.Rules.from(Map.of("EVENT_HORIZON","2"));
        assertThrows(IllegalArgumentException.class, () -> history.update(new HashMap<>(), List.of(), modified));
    }
}
