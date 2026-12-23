package com.guoyuan.market.push;

import java.util.Set;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

@Configuration(proxyBeanMethods = false)
@EnableWebSocket
class PushWebSocket implements WebSocketConfigurer {
    static final String PATH = "/ws/push";

    private final PushHandler handler;
    private final Set<String> allowedOrigins;

    PushWebSocket(PushHandler handler, @Value("${guoyuan.push.allowed-origins}") Set<String> allowedOrigins) {
        this.handler = handler;
        this.allowedOrigins = allowedOrigins;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(handler, PATH).setAllowedOrigins(allowedOrigins.toArray(String[]::new));
    }
}
