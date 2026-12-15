package com.guoyuan.market.push;

import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.PingMessage;
import org.springframework.web.socket.PongMessage;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectReader;
import tools.jackson.databind.json.JsonMapper;

@Component
class PushHandler extends TextWebSocketHandler {
    private static final Logger log = LoggerFactory.getLogger(PushHandler.class);
    private static final String DEMO_CHANNEL = "demo";
    private static final CloseStatus EXPIRED = new CloseStatus(4401, "Token expired");
    private static final CloseStatus SLOW_CLIENT = new CloseStatus(1013, "Send queue full");
    private static final CloseStatus HEARTBEAT_TIMEOUT = new CloseStatus(1001, "Heartbeat timeout");
    private static final Duration HEARTBEAT_INTERVAL = Duration.ofSeconds(15);
    private static final PingMessage PING = new PingMessage();
    // An internal queue marker wakes an idle writer when its session closes.
    private static final TextMessage END = new TextMessage("");

    private final Map<String, Connection> connections = new ConcurrentHashMap<>();
    private final JsonMapper json;
    private final ObjectReader commands;
    private final boolean demoEnabled;
    private final Timer sendTime;
    private final Counter queueOverflows;
    private final MeterRegistry metrics;

    PushHandler(JsonMapper json, MeterRegistry metrics, @Value("${guoyuan.push.demo-enabled}") boolean demoEnabled) {
        this.json = json;
        this.commands = json.reader().with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
        this.demoEnabled = demoEnabled;
        this.metrics = metrics;
        this.sendTime = metrics.timer("push.send");
        this.queueOverflows = metrics.counter("push.queue.overflow");
        metrics.gauge("push.connections", connections, Map::size);
        metrics.gauge("push.subscriptions", connections,
                active -> active.values().stream().filter(connection -> connection.subscribed).count());
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws IOException {
        if (!(session.getPrincipal() instanceof JwtAuthenticationToken authentication)) {
            session.close(CloseStatus.POLICY_VIOLATION);
            return;
        }
        session.setTextMessageSizeLimit(4096);
        Connection connection = new Connection(session, authentication.getToken().getExpiresAt());
        connections.put(session.getId(), connection);
        Thread.startVirtualThread(connection::send);
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        Connection connection = connections.get(session.getId());
        if (connection == null || connection.expireIfDue(Instant.now())) {
            return;
        }

        JsonNode command;
        try {
            command = commands.readTree(message.getPayload());
        } catch (JacksonException ex) {
            connection.error("", "invalid_message");
            return;
        }
        if (command == null || !command.isObject()) {
            connection.error("", "invalid_message");
            return;
        }
        String requestId = command.path("request_id").stringValue("");
        if (requestId.isBlank() || requestId.length() > 128) {
            connection.error("", "invalid_message");
            return;
        }
        String type = command.path("type").stringValue("");
        if (!(type.equals("subscribe") || type.equals("unsubscribe"))) {
            connection.error(requestId, "invalid_message");
            return;
        }
        if (!demoEnabled || !DEMO_CHANNEL.equals(command.path("channel").stringValue(""))) {
            connection.error(requestId, "unknown_channel");
            return;
        }
        connection.subscribe(requestId, type.equals("subscribe"));
    }

    @Override
    protected void handlePongMessage(WebSocketSession session, PongMessage message) {
        Connection connection = connections.get(session.getId());
        if (connection != null) {
            connection.pong();
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        Connection connection = connections.get(session.getId());
        if (connection != null) {
            connection.close(CloseStatus.SERVER_ERROR, "transport_error");
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        Connection connection = connections.get(session.getId());
        if (connection != null && connection.remove()) {
            metrics.counter("push.disconnects", "reason", "peer_or_transport").increment();
        }
    }

    @Scheduled(fixedDelay = 1000)
    void checkConnections() {
        Instant now = Instant.now();
        connections.values().forEach(connection -> connection.checkHeartbeat(now));
    }

    private TextMessage frame(Map<String, ?> fields) {
        return new TextMessage(json.writeValueAsString(fields));
    }

    private record PushEvent(String channel, String id, Instant occurredAt, Map<String, ?> payload) {
    }

    private final class Connection {
        private final WebSocketSession session;
        private final Instant expiresAt;
        private final ArrayBlockingQueue<WebSocketMessage<?>> outbound = new ArrayBlockingQueue<>(32);
        private volatile boolean subscribed;
        private volatile boolean closed;
        private Instant nextPing = Instant.now().plus(HEARTBEAT_INTERVAL);
        private Instant pongDue;

        private Connection(WebSocketSession session, Instant expiresAt) {
            this.session = session;
            this.expiresAt = expiresAt;
        }

        synchronized void subscribe(String requestId, boolean subscribe) {
            boolean newlySubscribed = subscribe && !subscribed;
            subscribed = subscribe;
            enqueue(frame(Map.of("type", "ack", "request_id", requestId, "channel", DEMO_CHANNEL)));
            if (newlySubscribed) {
                deliver(new PushEvent(DEMO_CHANNEL, "demo-1", Instant.now(), Map.of("message", "hello")));
            }
        }

        synchronized void deliver(PushEvent event) {
            if (subscribed && DEMO_CHANNEL.equals(event.channel())) {
                enqueue(frame(Map.of("type", "event", "version", 1, "channel", event.channel(),
                        "event_id", event.id(), "occurred_at", event.occurredAt().toString(),
                        "payload", event.payload())));
            }
        }

        void error(String requestId, String code) {
            enqueue(frame(Map.of("type", "error", "request_id", requestId, "code", code)));
        }

        synchronized void enqueue(WebSocketMessage<?> message) {
            if (!closed && !outbound.offer(message)) {
                queueOverflows.increment();
                close(SLOW_CLIENT, "queue_overflow");
            }
        }

        synchronized void checkHeartbeat(Instant now) {
            if (closed || expireIfDue(now)) {
                return;
            }
            if (pongDue != null && !now.isBefore(pongDue)) {
                close(HEARTBEAT_TIMEOUT, "heartbeat_timeout");
            } else if (pongDue == null && !now.isBefore(nextPing)) {
                pongDue = now.plus(HEARTBEAT_INTERVAL);
                enqueue(PING);
            }
        }

        synchronized void pong() {
            if (pongDue != null) {
                pongDue = null;
                nextPing = Instant.now().plus(HEARTBEAT_INTERVAL);
            }
        }

        boolean expireIfDue(Instant now) {
            if (now.isBefore(expiresAt)) {
                return false;
            }
            close(EXPIRED, "token_expired");
            return true;
        }

        void send() {
            try {
                for (WebSocketMessage<?> message = outbound.take(); message != END; message = outbound.take()) {
                    if (closed || expireIfDue(Instant.now())) {
                        return;
                    }
                    long started = System.nanoTime();
                    session.sendMessage(message);
                    sendTime.record(Duration.ofNanos(System.nanoTime() - started));
                }
            } catch (IOException | IllegalStateException ex) {
                close(CloseStatus.SERVER_ERROR, "send_error");
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                close(CloseStatus.GOING_AWAY, "interrupted");
            }
        }

        synchronized boolean remove() {
            if (closed) {
                return false;
            }
            closed = true;
            outbound.clear();
            outbound.add(END);
            connections.remove(session.getId(), this);
            return true;
        }

        void close(CloseStatus status, String reason) {
            if (remove()) {
                metrics.counter("push.disconnects", "reason", reason).increment();
                Thread.startVirtualThread(() -> {
                    try {
                        session.close(status);
                    } catch (IOException | IllegalStateException ex) {
                        log.debug("Could not close push connection {}", session.getId(), ex);
                    }
                });
            }
        }
    }
}
