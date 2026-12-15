package com.guoyuan.market.auth;

import java.time.Duration;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("guoyuan.auth")
record AuthProperties(String username, String password, Role role, Duration ttl,
                      String issuer, String audience, boolean secureCookie) {

    AuthProperties {
        if (username.isBlank() || password.isBlank()) {
            throw new IllegalArgumentException("Configure GUOYUAN_AUTH_USERNAME and GUOYUAN_AUTH_PASSWORD");
        }
        if (ttl.toSeconds() < 1 || ttl.compareTo(Duration.ofHours(1)) > 0) {
            throw new IllegalArgumentException("GUOYUAN_JWT_TTL must be between 1 second and 1 hour");
        }
    }

    enum Role {
        USER, ADMIN
    }
}
