package org.guoyuan.features;

import java.time.LocalDate;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class AlertBridgeTest {
    @Test
    void relayDeduplicatesAndChecksIdentity() throws Exception {
        var updates = mock(Updates.class);
        var bridge = new AlertBridge(updates, new ObjectMapper());
        try {
            String id = "a".repeat(64);
            String payload = "{\"event_id\":\"" + id + "\",\"replay\":true}";
            bridge.relay(id,payload);
            bridge.relay(id,payload);
            verify(updates,times(1)).alert(payload);
            assertThrows(IllegalArgumentException.class, () -> bridge.relay("c".repeat(64), payload));
            assertThrows(IllegalArgumentException.class, () -> bridge.relay(id,payload.replace("true","false")));
            assertEquals(400,bridge.alerts(id,"bad/asset","close",10,LocalDate.now()).getStatusCode().value());
            assertEquals(400,bridge.alerts(id,"SAMPLE","yield",101,LocalDate.now()).getStatusCode().value());
        } finally {
            bridge.stop();
        }
    }
}
