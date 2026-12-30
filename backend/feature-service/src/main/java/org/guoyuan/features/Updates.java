package org.guoyuan.features;

import java.io.IOException;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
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
import tools.jackson.databind.node.ObjectNode;

@Configuration
@EnableWebSocket
class Updates extends TextWebSocketHandler implements WebSocketConfigurer {
    private static final CloseStatus TOKEN_EXPIRED = new CloseStatus(4401, "Token expired");
    private static final String REPLAY_PATH = "/ws/replay";
    private static final List<String> QUOTE_FIELDS = List.of(
            "batch_id", "wind_code", "measure", "trade_date", "revision", "display_name", "value", "change_unit",
            "return_1d", "yield_change_1d_bp", "volatility_20", "drawdown_20", "momentum_20", "trend_20",
            "rsi_14", "macd_hist_2x", "window_status", "state_name");
    private final Set<WebSocketSession> marketListeners = ConcurrentHashMap.newKeySet();
    private final Set<WebSocketSession> replayListeners = ConcurrentHashMap.newKeySet();
    private final Map<String, Instant> replayExpirations = new ConcurrentHashMap<>();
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
        if (listeners(session) == replayListeners) {
            String header = session.getHandshakeHeaders().getFirst("X-Guoyuan-Session-Expires-At");
            if (header != null) {
                Instant expiresAt;
                try {
                    expiresAt = Instant.ofEpochMilli(Long.parseLong(header));
                } catch (NumberFormatException invalid) {
                    session.close(CloseStatus.POLICY_VIOLATION);
                    return;
                }
                if (!Instant.now().isBefore(expiresAt)) {
                    session.close(TOKEN_EXPIRED);
                    return;
                }
                replayExpirations.put(session.getId(), expiresAt);
            }
        }
        listeners(session).add(safe);
        safe.sendMessage(new TextMessage("{\"type\":\"ready\"}"));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        listeners(session).removeIf(s -> s.getId().equals(session.getId()));
        if (listeners(session) == replayListeners) replayExpirations.remove(session.getId());
    }

    private Set<WebSocketSession> listeners(WebSocketSession session) {
        var uri = session.getUri();
        return uri != null && REPLAY_PATH.equals(uri.getPath()) ? replayListeners : marketListeners;
    }

    void publish(String latest, List<JsonNode> rows) {
        publishMarket(latest);
        if (replayListeners.isEmpty()) return;
        publishReplay(rows.stream().map(this::quote).toList());
    }

    boolean hasMarketListeners() { return !marketListeners.isEmpty(); }

    void publishMarket(String latest) {
        if (hasMarketListeners()) {
            broadcast(marketListeners, new TextMessage("{\"type\":\"snapshot\",\"assets\":" + latest + "}"));
        }
    }

    void publishReplay(List<? extends JsonNode> quotes) {
        if (replayListeners.isEmpty()) return;
        broadcast(replayListeners, new TextMessage("{\"type\":\"snapshot\",\"assets\":"
                + json.writeValueAsString(quotes) + "}"));
    }

    ObjectNode quote(JsonNode row) {
        var quote = json.createObjectNode();
        for (var field : QUOTE_FIELDS) quote.set(field, row.path(field));
        if (!quote.path("revision").isNull() && !quote.path("revision").isMissingNode()) {
            quote.put("revision", quote.required("revision").asString());
        }
        return quote;
    }

    void alert(String payload) {
        var message = new TextMessage("{\"type\":\"alert.triggered\",\"event\":" + payload + "}");
        broadcast(marketListeners, message);
        broadcast(replayListeners, message);
    }

    void news(String payload) {
        broadcast(replayListeners, new TextMessage("{\"type\":\"news.received\",\"event\":" + payload + "}"));
    }

    @Scheduled(fixedDelay = 15000)
    void heartbeat() {
        // Keep the workbench proxy connection open when the replay pauses or is finished.
        broadcast(replayListeners, new TextMessage("{\"type\":\"heartbeat\"}"));
    }

    @Scheduled(fixedDelay = 1000)
    void expireReplaySessions() {
        for (var session : replayListeners) {
            expireReplaySession(session);
        }
    }

    private boolean expireReplaySession(WebSocketSession session) {
        synchronized (session) {
            var expiresAt = replayExpirations.get(session.getId());
            if (expiresAt == null || Instant.now().isBefore(expiresAt)) return false;
            replayListeners.remove(session);
            replayExpirations.remove(session.getId());
            try { session.close(TOKEN_EXPIRED); } catch (IOException ignored) {}
            return true;
        }
    }

    private void broadcast(Set<WebSocketSession> listeners, TextMessage event) {
        for (var session : listeners) {
            synchronized (session) {
                if (!listeners.contains(session)) continue;
                if (listeners == replayListeners && expireReplaySession(session)) continue;
                try {
                    if (session.isOpen()) session.sendMessage(event);
                    else {
                        listeners.remove(session);
                        if (listeners == replayListeners) replayExpirations.remove(session.getId());
                    }
                } catch (Exception e) {
                    listeners.remove(session);
                    if (listeners == replayListeners) replayExpirations.remove(session.getId());
                    try { session.close(CloseStatus.SERVER_ERROR); } catch (IOException ignored) {}
                }
            }
        }
    }
}
