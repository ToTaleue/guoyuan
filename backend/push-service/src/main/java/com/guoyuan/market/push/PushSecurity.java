package com.guoyuan.market.push;

import java.time.Duration;
import java.util.Set;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.security.config.Customizer;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.jwt.JwtAudienceValidator;
import org.springframework.security.oauth2.jwt.JwtClaimValidator;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtTimestampValidator;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.util.StringUtils;
import org.springframework.web.util.WebUtils;

@Configuration(proxyBeanMethods = false)
class PushSecurity {
    @Bean
    SecurityFilterChain pushSecurityChain(HttpSecurity http,
                                          @Value("${guoyuan.push.allowed-origins}") Set<String> allowedOrigins)
            throws Exception {
        return http
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                        .requestMatchers(HttpMethod.GET, "/actuator/health", "/actuator/prometheus", "/actuator/metrics", "/actuator/metrics/**")
                        .permitAll()
                        .requestMatchers(HttpMethod.GET, PushWebSocket.PATH).access((authentication, context) -> {
                            String origin = context.getRequest().getHeader(HttpHeaders.ORIGIN);
                            return new AuthorizationDecision(authentication.get() instanceof JwtAuthenticationToken
                                    && origin != null && allowedOrigins.contains(origin));
                        })
                        .anyRequest().denyAll())
                .oauth2ResourceServer(oauth -> oauth
                        .bearerTokenResolver(request -> {
                            if (!HttpMethod.GET.matches(request.getMethod())
                                    || !PushWebSocket.PATH.equals(request.getServletPath())) {
                                return null;
                            }
                            var cookie = WebUtils.getCookie(request, "guoyuan_ws");
                            return cookie == null ? null : cookie.getValue();
                        })
                        .jwt(Customizer.withDefaults()))
                .build();
    }

    @Bean
    JwtDecoder pushJwtDecoder(@Value("${guoyuan.auth.jwks-uri}") String jwksUri,
                              @Value("${guoyuan.auth.issuer}") String issuer,
                              @Value("${guoyuan.auth.audience}") String audience) {
        var decoder = NimbusJwtDecoder.withJwkSetUri(jwksUri).build();
        decoder.setJwtValidator(new DelegatingOAuth2TokenValidator<>(
                JwtValidators.createDefaultWithIssuer(issuer),
                new JwtTimestampValidator(Duration.ZERO),
                new JwtAudienceValidator(audience),
                new JwtClaimValidator<String>("sub", StringUtils::hasText),
                new JwtClaimValidator<>("exp", value -> value != null)));
        return decoder;
    }
}
