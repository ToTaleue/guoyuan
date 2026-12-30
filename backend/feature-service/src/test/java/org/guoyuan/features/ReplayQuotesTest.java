package org.guoyuan.features;

import java.net.URI;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ReplayQuotesTest {
    private final ObjectMapper json = new ObjectMapper();
    private final Updates updates = spy(new Updates(json));
    private final ReplayQuotes quotes = new ReplayQuotes(updates, json, true);

    @Test
    void replayAndWarehouseHydrationKeepTheLatestBusinessRevision() {
        quotes.merge(row("batch-a", "close", "2025-10-01", "10", "1"));
        quotes.merge(row("batch-a", "close", "2025-10-02", "2", "2"));
        quotes.hydrate(List.of(row("batch-a", "close", "2025-10-01", "999", "3"),
                row("batch-a", "close", "2025-10-02", "2", "4"),
                row("batch-a", "yield", "2025-10-02", "1", "5"),
                row("batch-b", "close", "2025-10-02", "1", "6")));
        quotes.merge(row("batch-a", "close", "2025-10-02", "18446744073709551615", "7"));
        quotes.merge(row("batch-a", "close", "2025-10-02", "9223372036854775807", "8"));
        assertEquals(List.of("7", "5", "6"), quotes.snapshot().stream().map(r -> r.get("value").asString()).toList());
        assertEquals("18446744073709551615", quotes.snapshot().getFirst().get("revision").asString());
        assertFalse(quotes.snapshot().getFirst().has("observations"));
    }

    @Test
    void flushesOneCoalescedSnapshotToReplayAndLeavesMarketOnCommittedRows() throws Exception {
        var replay = new AtomicReference<TextMessage>();
        var market = new AtomicReference<TextMessage>();
        connect("/ws/replay", replay);
        connect("/ws/market", market);
        quotes.merge(row("batch-a", "close", "2025-10-01", "1", "1"));
        quotes.merge(row("batch-a", "close", "2025-10-02", "1", "2"));
        quotes.hydrate(List.of(row("batch-a", "close", "2025-10-01", "1", "1")));
        assertEquals("ready", payload(market).get("type").asString());
        assertEquals("2", payload(replay).get("assets").get(0).get("value").asString());
        updates.publishMarket("[{\"value\":\"1\",\"observations\":1}]");
        assertEquals(1, payload(market).get("assets").get(0).get("observations").asInt());
        assertEquals("2", payload(replay).get("assets").get(0).get("value").asString());
        verify(updates, times(1)).publishReplay(anyList());
    }

    private void connect(String path, AtomicReference<TextMessage> received) throws Exception {
        var session = mock(WebSocketSession.class);
        when(session.getUri()).thenReturn(URI.create(path));
        when(session.getHandshakeHeaders()).thenReturn(new HttpHeaders());
        when(session.getId()).thenReturn(path);
        when(session.isOpen()).thenReturn(true);
        doAnswer(call -> { received.set(call.getArgument(0)); return null; }).when(session).sendMessage(any());
        updates.afterConnectionEstablished(session);
    }

    private JsonNode payload(AtomicReference<TextMessage> message) {
        return json.readTree(message.get().getPayload());
    }

    private JsonNode row(String batch, String measure, String day, String revision, String value) {
        return json.createObjectNode().put("batch_id", batch).put("wind_code", "ASSET.1").put("measure", measure)
                .put("trade_date", day).put("revision", revision).put("value", value).put("observations", 42);
    }
}
