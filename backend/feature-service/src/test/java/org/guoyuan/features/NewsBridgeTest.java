package org.guoyuan.features;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class NewsBridgeTest {
    @Test
    void rebuildsLastFiftyUniqueEventsInReverseReceiveOrder() {
        var json = new ObjectMapper();
        var updates = mock(Updates.class);
        var bridge = new NewsBridge(updates, json);
        var restarted = new NewsBridge(updates, json);
        for (int index = 0; index < 60; index++) {
            String key = "%064x".formatted(index);
            String payload = "{\"event_id\":\"" + key + "\",\"replay\":true}";
            assertTrue(bridge.remember(key, payload));
            assertFalse(bridge.remember(key, payload));
            restarted.remember(key, payload);
        }
        assertEquals(50, bridge.recent().size());
        assertEquals("%064x".formatted(59), bridge.recent().getFirst().path("event_id").asString());
        assertEquals("%064x".formatted(10), bridge.recent().getLast().path("event_id").asString());
        assertEquals(bridge.recent(), restarted.recent());
        assertThrows(IllegalArgumentException.class, () -> bridge.remember("bad", "{}"));
        assertThrows(IllegalArgumentException.class, () -> bridge.remember("a".repeat(64),
                "{\"event_id\":\"" + "a".repeat(64) + "\",\"replay\":false}"));
    }
}
