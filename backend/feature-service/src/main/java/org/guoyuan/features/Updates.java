package org.guoyuan.features;

import java.io.IOException;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Configuration
@EnableWebSocket
class Updates extends TextWebSocketHandler implements WebSocketConfigurer {
    private static final String REPLAY_PATH = "/ws/replay";
    private static final List<String> QUOTE_FIELDS = List.of(
            "wind_code", "trade_date", "display_name", "value", "measure", "volatility_20", "change_unit");
    private final Set<WebSocketSession> marketListeners = ConcurrentHashMap.newKeySet();
    private final Set<WebSocketSession> replayListeners = ConcurrentHashMap.newKeySet();
    private final ObjectMapper json;

    Updates(ObjectMapper json) {
        this.json = json;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        String origins = System.getenv("GUOYUAN_REPLAY_ALLOWED_ORIGINS");
        if (origins != null && !origins.isBlank()) {
            registry.addHandler(this, "/ws/market", REPLAY_PATH)
                    .setAllowedOrigins(Arrays.stream(origins.split(",")).map(String::strip).toArray(String[]::new));
        } else {
            registry.addHandler(this, "/ws/market");
        }
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws IOException {
        var safe = new ConcurrentWebSocketSessionDecorator(session, 3000, 256 * 1024);
        listeners(session).add(safe);
        safe.sendMessage(new TextMessage("{\"type\":\"ready\"}"));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        listeners(session).removeIf(s -> s.getId().equals(session.getId()));
    }

    private Set<WebSocketSession> listeners(WebSocketSession session) {
        var uri = session.getUri();
        return uri != null && REPLAY_PATH.equals(uri.getPath()) ? replayListeners : marketListeners;
    }

    void publish(String latest, List<JsonNode> rows) {
        broadcast(marketListeners, new TextMessage("{\"type\":\"snapshot\",\"assets\":" + latest + "}"));
        if (replayListeners.isEmpty()) return;
        // Send only the quote columns used by the workbench. The full snapshot can exceed the gateway frame limit.
        var quotes = json.createArrayNode();
        for (var row : rows) {
            var quote = quotes.addObject();
            for (var field : QUOTE_FIELDS) quote.set(field, row.path(field));
        }
        broadcast(replayListeners, new TextMessage("{\"type\":\"snapshot\",\"assets\":" + quotes + "}"));
    }

    void alert(String payload) {
        var message = new TextMessage("{\"type\":\"alert.triggered\",\"event\":" + payload + "}");
        broadcast(marketListeners, message);
        broadcast(replayListeners, message);
    }

    @Scheduled(fixedDelay = 15000)
    void heartbeat() {
        // Keep the workbench proxy connection open when the replay pauses or is finished.
        broadcast(replayListeners, new TextMessage("{\"type\":\"heartbeat\"}"));
    }

    private void broadcast(Set<WebSocketSession> listeners, TextMessage event) {
        for (var session : listeners) {
            try {
                if (session.isOpen()) session.sendMessage(event);
                else listeners.remove(session);
            } catch (Exception e) {
                listeners.remove(session);
                try { session.close(CloseStatus.SERVER_ERROR); } catch (IOException ignored) {}
            }
        }
    }
}
