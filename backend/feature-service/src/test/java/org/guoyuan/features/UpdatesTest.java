package org.guoyuan.features;

import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class UpdatesTest {
    @Test
    void expiredReplayConnectionIsClosedAndReceivesNoMoreFrames() throws Exception {
        var updates = new Updates(new ObjectMapper());
        var session = replaySession(String.valueOf(Instant.now().plusMillis(1000).toEpochMilli()));
        updates.afterConnectionEstablished(session);
        verify(session).sendMessage(new TextMessage("{\"type\":\"ready\"}"));

        Thread.sleep(1100);
        updates.expireReplaySessions();
        verify(session).close(new CloseStatus(4401, "Token expired"));
        updates.news("{}");
        updates.heartbeat();
        verify(session, times(1)).sendMessage(any());
    }

    @Test
    void expiredOrMalformedReplayHandshakeIsClosedImmediately() throws Exception {
        var updates = new Updates(new ObjectMapper());
        var expired = replaySession("0");
        updates.afterConnectionEstablished(expired);
        verify(expired).close(new CloseStatus(4401, "Token expired"));
        verify(expired, never()).sendMessage(any());

        var invalid = replaySession("invalid");
        updates.afterConnectionEstablished(invalid);
        verify(invalid).close(CloseStatus.POLICY_VIOLATION);
        verify(invalid, never()).sendMessage(any());
    }

    private WebSocketSession replaySession(String expiry) {
        var session = mock(WebSocketSession.class);
        var headers = new HttpHeaders();
        headers.set("X-Guoyuan-Session-Expires-At", expiry);
        when(session.getHandshakeHeaders()).thenReturn(headers);
        when(session.getUri()).thenReturn(URI.create("/ws/replay"));
        when(session.getId()).thenReturn(expiry);
        when(session.isOpen()).thenReturn(true);
        return session;
    }

    @Test
    void workbenchFrameFitsAllAssetsAndIncludesLiveFeatures() throws Exception {
        var json = new ObjectMapper();
        var updates = new Updates(json);
        var session = mock(WebSocketSession.class);
        when(session.getUri()).thenReturn(URI.create("/ws/replay"));
        when(session.getHandshakeHeaders()).thenReturn(new HttpHeaders());
        when(session.getId()).thenReturn("workbench");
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
