package org.guoyuan.features;

import java.net.URI;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class UpdatesTest {
    @Test
    void workbenchFrameFitsAllAssetsAndIncludesLiveFeatures() throws Exception {
        var json = new ObjectMapper();
        var updates = new Updates(json);
        var session = mock(WebSocketSession.class);
        when(session.getUri()).thenReturn(URI.create("/ws/replay"));
        when(session.isOpen()).thenReturn(true);
        var last = new AtomicReference<TextMessage>();
        doAnswer(call -> { last.set(call.getArgument(0)); return null; }).when(session).sendMessage(any());
        updates.afterConnectionEstablished(session);

        var rows = new ArrayList<JsonNode>();
        for (int i = 0; i < 39; i++) {
            var row = json.createObjectNode().put("batch_id", "a".repeat(64)).put("wind_code", "asset." + i)
                    .put("display_name", "行情资产名称".repeat(4)).put("measure", "close").put("trade_date", "2025-10-01")
                    .put("value", "12345.67890000").put("revision", 1).put("change_unit", "ratio")
                    .put("window_status", "ok").put("state_name", "高波动状态").put("observations", 12345);
            for (String field : new String[]{"return_1d", "volatility_20", "drawdown_20", "momentum_20", "trend_20",
                    "rsi_14", "macd_hist_2x"}) row.put(field, -0.12345678901234567);
            row.putNull("yield_change_1d_bp");
            rows.add(row);
        }
        updates.publish("[]", rows);
        var frame = last.get();
        assertTrue(frame.asBytes().length <= 30 * 1024, "frame bytes: " + frame.asBytes().length);
        var assets = json.readTree(frame.getPayload()).required("assets");
        assertEquals(39, assets.size());
        var first = assets.get(0);
        assertEquals("高波动状态", first.required("state_name").asString());
        assertEquals(rows.getFirst().get("return_1d"), first.get("return_1d"));
        assertTrue(first.required("yield_change_1d_bp").isNull());
        assertFalse(first.has("observations"));
    }
}
