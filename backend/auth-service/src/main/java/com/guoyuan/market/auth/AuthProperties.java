package com.guoyuan.market.auth;

import java.time.Duration;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("guoyuan.auth")
record AuthProperties(String adminUsername, String adminPassword, Duration ttl, String issuer, String audience,
                      boolean secureCookie, boolean demoLoginEnabled) {

    AuthProperties {
        if (ttl.toSeconds() < 1 || ttl.compareTo(Duration.ofHours(1)) > 0) {
            throw new IllegalArgumentException("GUOYUAN_JWT_TTL must be between 1 second and 1 hour");
        }
    }
}
