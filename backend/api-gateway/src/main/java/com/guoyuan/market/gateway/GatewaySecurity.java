package com.guoyuan.market.gateway;

import java.time.Duration;
import java.util.Set;

import reactor.core.publisher.Mono;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.http.HttpCookie;
import org.springframework.http.HttpMethod;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.authorization.AuthorizationResult;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.reactive.EnableWebFluxSecurity;
import org.springframework.security.config.web.server.ServerHttpSecurity;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.jwt.JwtAudienceValidator;
import org.springframework.security.oauth2.jwt.JwtTimestampValidator;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusReactiveJwtDecoder;
import org.springframework.security.oauth2.jwt.ReactiveJwtDecoder;
import org.springframework.security.oauth2.server.resource.authentication.BearerTokenAuthenticationToken;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.security.oauth2.server.resource.web.server.authentication.ServerBearerTokenAuthenticationConverter;
import org.springframework.security.web.server.SecurityWebFilterChain;
import org.springframework.security.web.server.context.NoOpServerSecurityContextRepository;
import org.springframework.security.web.server.util.matcher.ServerWebExchangeMatchers;
import org.springframework.util.StringUtils;
import org.springframework.web.server.ServerWebExchange;

@Configuration(proxyBeanMethods = false)
@EnableWebFluxSecurity
class GatewaySecurity {

    private static final String PUSH_PATH = "/ws/push";

    @Bean
    SecurityWebFilterChain gatewaySecurityChain(ServerHttpSecurity http,
                                                @Value("${guoyuan.push.allowed-origins}") Set<String> allowedOrigins) {
        var pushHandshake = ServerWebExchangeMatchers.pathMatchers(HttpMethod.GET, PUSH_PATH, "/ws/replay");
        var bearerHeader = new ServerBearerTokenAuthenticationConverter();
        return http
                .securityContextRepository(NoOpServerSecurityContextRepository.getInstance())
                .csrf(ServerHttpSecurity.CsrfSpec::disable)
                .authorizeExchange(auth -> auth
                        .pathMatchers(HttpMethod.POST, "/api/auth/login", "/api/auth/demo").permitAll()
                        .pathMatchers(HttpMethod.GET, "/api/auth/login-options", "/api/auth/jwks", "/actuator/health", "/actuator/prometheus").permitAll()
                        .pathMatchers(HttpMethod.GET, "/api/data/graphiql").permitAll()
                        .pathMatchers(HttpMethod.GET, "/swagger-ui.html", "/swagger-ui/**",
                                "/v3/api-docs/swagger-config", "/v3/api-docs/auth", "/v3/api-docs/data").permitAll()
                        .pathMatchers(HttpMethod.POST, "/api/replay/start", "/api/replay/reset").access((authentication, context) ->
                                authentication.<AuthorizationResult>map(authenticated -> new AuthorizationDecision(
                                        authenticated instanceof JwtAuthenticationToken jwt
                                                && jwt.getToken().getClaimAsStringList("roles") != null
                                                && jwt.getToken().getClaimAsStringList("roles").contains("ADMIN")))
                                        .defaultIfEmpty(new AuthorizationDecision(false)))
                        .pathMatchers(HttpMethod.GET, PUSH_PATH, "/ws/replay").access((authentication, context) -> {
                            String origin = context.getExchange().getRequest().getHeaders().getOrigin();
                            return authentication
                                    .<AuthorizationResult>map(authenticated -> new AuthorizationDecision(
                                            authenticated instanceof JwtAuthenticationToken
                                                    && origin != null && allowedOrigins.contains(origin)))
                                    .defaultIfEmpty(new AuthorizationDecision(false));
                        })
                        .pathMatchers("/api/**").authenticated()
                        .anyExchange().denyAll())
                .oauth2ResourceServer(oauth -> oauth
                        .bearerTokenConverter(exchange -> pushHandshake.matches(exchange).flatMap(match -> {
                            if (!match.isMatch()) {
                                return bearerHeader.convert(exchange);
                            }
                            return Mono.justOrEmpty(exchange.getRequest().getCookies().getFirst("guoyuan_ws"))
                                    .map(HttpCookie::getValue)
                                    .filter(StringUtils::hasText)
                                    .map(BearerTokenAuthenticationToken::new);
                        }))
                        .jwt(Customizer.withDefaults()))
                .build();
    }

    @Bean
    GlobalFilter replaySessionExpiry() {
        return new ReplaySessionExpiryFilter();
    }

    private static final class ReplaySessionExpiryFilter implements GlobalFilter, Ordered {
        @Override
        public int getOrder() {
            return 0;
        }

        @Override
        public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
            if (!"/ws/replay".equals(exchange.getRequest().getPath().value())) {
                return chain.filter(exchange);
            }
            String header = "X-Guoyuan-Session-Expires-At";
            var request = exchange.getRequest().mutate().headers(headers -> headers.remove(header)).build();
            return exchange.getPrincipal()
                    .ofType(JwtAuthenticationToken.class)
                    .flatMap(jwt -> Mono.justOrEmpty(jwt.getToken().getExpiresAt()))
                    .map(expiresAt -> request.mutate().header(header, String.valueOf(expiresAt.toEpochMilli())).build())
                    .defaultIfEmpty(request)
                    .flatMap(upstream -> chain.filter(exchange.mutate().request(upstream).build()));
        }
    }

    @Bean
    ReactiveJwtDecoder gatewayJwtDecoder(@Value("${guoyuan.auth.jwks-uri}") String jwksUri,
                                         @Value("${guoyuan.auth.issuer}") String issuer,
                                         @Value("${guoyuan.auth.audience}") String audience) {
        var decoder = NimbusReactiveJwtDecoder.withJwkSetUri(jwksUri).build();
        decoder.setJwtValidator(new DelegatingOAuth2TokenValidator<>(
                JwtValidators.createDefaultWithIssuer(issuer),
                new JwtTimestampValidator(Duration.ZERO),
                new JwtAudienceValidator(audience)));
        return decoder;
    }
}
