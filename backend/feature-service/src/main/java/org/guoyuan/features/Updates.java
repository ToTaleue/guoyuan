package org.guoyuan.features;

import java.io.IOException;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator;
import org.springframework.web.socket.handler.TextWebSocketHandler;

@Configuration
@EnableWebSocket
class Updates extends TextWebSocketHandler implements WebSocketConfigurer {
    private final Set<WebSocketSession> listeners = ConcurrentHashMap.newKeySet();

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(this, "/ws/market");
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws IOException {
        var safe = new ConcurrentWebSocketSessionDecorator(session, 3000, 256 * 1024);
        listeners.add(safe);
        safe.sendMessage(new TextMessage("{\"type\":\"ready\"}"));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        listeners.removeIf(s -> s.getId().equals(session.getId()));
    }

    void publish(String latest) {
        broadcast(new TextMessage("{\"type\":\"snapshot\",\"assets\":" + latest + "}"));
    }

    void alert(String payload) {
        broadcast(new TextMessage("{\"type\":\"alert.triggered\",\"event\":" + payload + "}"));
    }

    private void broadcast(TextMessage event) {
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
