package com.guoyuan.market.push;

import java.time.Instant;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class PushHandlerTest {
    private final JsonMapper json = JsonMapper.builder().build();
    private final SimpleMeterRegistry metrics = new SimpleMeterRegistry();
    private final LinkedBlockingQueue<TextMessage> frames = new LinkedBlockingQueue<>();
    private final LinkedBlockingQueue<CloseStatus> closes = new LinkedBlockingQueue<>();

    @Test
    void unauthenticatedSessionIsRejected() throws Exception {
        var handler = new PushHandler(json, metrics, true);
        var session = mock(WebSocketSession.class);
        handler.afterConnectionEstablished(session);
        verify(session).close(CloseStatus.POLICY_VIOLATION);
        assertThat(metrics.get("push.connections").gauge().value()).isZero();
    }

    @Test
    void subscribesOnceAndRejectsInvalidMessagesAndUnknownChannels() throws Exception {
        var handler = new PushHandler(json, metrics, true);
        var session = session(Instant.now().plusSeconds(60));
        handler.afterConnectionEstablished(session);
        try {
            handler.handleTextMessage(session, new TextMessage("{"));
            assertThat(frame().path("code").asString()).isEqualTo("invalid_message");
            handler.handleTextMessage(session, command("subscribe", "private", "1"));
            assertThat(frame().path("code").asString()).isEqualTo("unknown_channel");
            handler.handleTextMessage(session, command("subscribe", "demo", "2"));
            assertThat(frame().path("type").asString()).isEqualTo("ack");
            assertThat(frame().path("event_id").asString()).isEqualTo("demo-1");
            handler.handleTextMessage(session, command("subscribe", "demo", "3"));
            assertThat(frame().path("request_id").asString()).isEqualTo("3");
            handler.handleTextMessage(session, command("unsubscribe", "demo", "4"));
            assertThat(frame().path("request_id").asString()).isEqualTo("4");
            assertThat(metrics.get("push.subscriptions").gauge().value()).isZero();
        } finally {
            handler.afterConnectionClosed(session, CloseStatus.NORMAL);
        }
        assertThat(metrics.get("push.connections").gauge().value()).isZero();
    }

    @Test
    void disabledDemoChannelAndExpiredTokenAreRejected() throws Exception {
        var handler = new PushHandler(json, metrics, false);
        var session = session(Instant.now().plusSeconds(60));
        handler.afterConnectionEstablished(session);
        try {
            handler.handleTextMessage(session, command("subscribe", "demo", "1"));
            assertThat(frame().path("code").asString()).isEqualTo("unknown_channel");
        } finally {
            handler.afterConnectionClosed(session, CloseStatus.NORMAL);
        }
        var expired = session(Instant.now().minusSeconds(1));
        handler.afterConnectionEstablished(expired);
        handler.checkConnections();
        assertThat(closes.poll(3, TimeUnit.SECONDS)).isEqualTo(new CloseStatus(4401, "Token expired"));
        assertThat(metrics.get("push.connections").gauge().value()).isZero();
    }

    private WebSocketSession session(Instant expiration) throws Exception {
        var session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn("fixture");
        var jwt = Jwt.withTokenValue("fixture").header("alg", "RS256").subject("fixture-user")
                .issuedAt(expiration.minusSeconds(120)).expiresAt(expiration).build();
        when(session.getPrincipal()).thenReturn(new JwtAuthenticationToken(jwt));
        doAnswer(invocation -> { frames.add(invocation.getArgument(0)); return null; }).when(session).sendMessage(any());
        doAnswer(invocation -> { closes.add(invocation.getArgument(0)); return null; }).when(session).close(any());
        return session;
    }

    private TextMessage command(String type, String channel, String id) {
        return new TextMessage("{\"type\":\"%s\",\"channel\":\"%s\",\"request_id\":\"%s\"}".formatted(type, channel, id));
    }

    private JsonNode frame() throws Exception {
        var message = frames.poll(3, TimeUnit.SECONDS);
        assertThat(message).isNotNull();
        return json.readTree(message.getPayload());
    }
}
