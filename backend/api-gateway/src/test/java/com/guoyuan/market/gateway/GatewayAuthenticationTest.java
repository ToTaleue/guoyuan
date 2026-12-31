package com.guoyuan.market.gateway;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.time.Duration;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Set;

import com.alibaba.csp.sentinel.adapter.gateway.common.rule.GatewayFlowRule;
import com.alibaba.csp.sentinel.adapter.gateway.common.rule.GatewayRuleManager;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.ReactiveJwtDecoder;
import org.springframework.test.context.DynamicPropertyRegistrar;
import org.springframework.test.context.bean.override.convention.TestBean;
import org.springframework.test.web.reactive.server.WebTestClient;
import org.springframework.web.reactive.socket.client.ReactorNettyWebSocketClient;
import reactor.core.publisher.Mono;
import reactor.netty.DisposableServer;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "server.address=127.0.0.1",
        "spring.cloud.gateway.server.webflux.websocket.allowed-origins[0]=http://127.0.0.1:5173",
        "spring.cloud.nacos.discovery.enabled=false",
        "spring.cloud.service-registry.auto-registration.enabled=false"
})
@Import(GatewayAuthenticationTest.FixtureConfiguration.class)
class GatewayAuthenticationTest {

    private static final Instant EXPIRES_AT = Instant.parse("2030-01-01T00:00:00Z");
    private static final String ACCESS_TOKEN = "fixture-access-token";
    private static final String DEMO_TOKEN = "fixture-demo-token";
    private static final String ADMIN_TOKEN = "fixture-admin-token";
    private static final List<String> ADMIN_PATHS = List.of(
            "/api/data/datasets", "/api/data/sources", "/api/data/sources/s1", "/api/data/sources/s1/preview",
            "/api/data/sources/s1/download", "/api/data/quality", "/api/data/calendar/quality",
            "/api/data/calendar/r1/source", "/api/data/lineage/status", "/api/replay/health",
            "/api/monitoring/prometheus/query");

    @LocalServerPort
    private int port;

    @TestBean(name = "gatewayJwtDecoder", methodName = "fixtureJwtDecoder", enforceOverride = true)
    private ReactiveJwtDecoder jwtDecoder;

    private static ReactiveJwtDecoder fixtureJwtDecoder() {
        return token -> {
            if (DEMO_TOKEN.equals(token)) {
                return Mono.just(Jwt.withTokenValue(token).header("alg", "RS256").subject("demo-viewer")
                        .claim("roles", List.of("USER")).claim("permissions", List.of()).expiresAt(EXPIRES_AT).build());
            }
            if (ADMIN_TOKEN.equals(token)) {
                return Mono.just(Jwt.withTokenValue(token).header("alg", "RS256").subject("fixture-admin")
                        .claim("roles", List.of("ADMIN")).claim("permissions", List.of("alert:write", "account:manage"))
                        .expiresAt(EXPIRES_AT).build());
            }
            if (!ACCESS_TOKEN.equals(token)) {
                return Mono.error(new BadJwtException("Unknown fixture token"));
            }
            return Mono.just(Jwt.withTokenValue(token).header("alg", "RS256").subject("fixture-user").claim("roles", List.of("USER")).expiresAt(EXPIRES_AT).build());
        };
    }

    private WebTestClient gateway;

    @BeforeEach
    void setUp() {
        gateway = WebTestClient.bindToServer().baseUrl("http://127.0.0.1:" + port).build();
    }

    @Test
    void queryingAssetsWithoutLoggingInReturnsUnauthorized() {
        gateway.get().uri("/api/data/assets").exchange().expectStatus().isUnauthorized();
    }

    @Test
    void bearerTokenReturnedByLoginLetsTheUserQueryAssets() {
        LoginResponse login = gateway.post().uri("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .bodyValue(new Credentials("fixture-user", "fixture-password"))
                .exchange().expectStatus().isOk().expectBody(LoginResponse.class).returnResult().getResponseBody();
        assertThat(login).isNotNull();

        gateway.get().uri("/api/data/assets").headers(headers -> headers.setBearerAuth(login.accessToken()))
                .exchange().expectStatus().isOk()
                .expectBody().jsonPath("$[0].assetId").isEqualTo("1");
    }

    @Test
    void publicDemoLoginLetsTheViewerReadAssetsAndStartReplay() {
        gateway.get().uri("/api/auth/login-options").exchange().expectStatus().isOk()
                .expectBody().jsonPath("$.demoLoginEnabled").isEqualTo(true);
        LoginResponse login = gateway.post().uri("/api/auth/demo")
                .exchange().expectStatus().isOk().expectBody(LoginResponse.class).returnResult().getResponseBody();
        assertThat(login).isNotNull();
        assertThat(login.accessToken()).isEqualTo(DEMO_TOKEN);
        gateway.get().uri("/api/data/assets").headers(headers -> headers.setBearerAuth(login.accessToken()))
                .exchange().expectStatus().isOk().expectBody().jsonPath("$[0].assetId").isEqualTo("1");
        gateway.post().uri("/api/replay/start").headers(headers -> headers.setBearerAuth(login.accessToken()))
                .exchange().expectStatus().isOk();
    }

    @Test
    void logoutIsPublicAndForwardsTheExpiredCookieHeader() {
        gateway.post().uri("/api/auth/logout").exchange().expectStatus().isNoContent()
                .expectHeader().valueEquals("Set-Cookie", "guoyuan_ws=; Max-Age=0; Path=/ws; HttpOnly; SameSite=Strict");
        gateway.post().uri("/api/auth/logout").headers(headers -> headers.setBearerAuth("expired-token"))
                .exchange().expectStatus().isNoContent()
                .expectHeader().exists("Set-Cookie");
    }

    @Test
    void replayNewsRequiresAuthenticationAndRewritesTheUpstreamPath() {
        gateway.get().uri("/api/replay/news/recent").exchange().expectStatus().isUnauthorized();
        gateway.get().uri("/api/replay/news/recent").headers(headers -> headers.setBearerAuth(ACCESS_TOKEN))
                .exchange().expectStatus().isOk().expectBody().jsonPath("$[0].event_id").isEqualTo("fixture");
    }

    @Test
    void replayHealthRequiresAdministratorAndRewritesTheUpstreamPath() {
        gateway.get().uri("/api/replay/health").exchange().expectStatus().isUnauthorized();
        gateway.get().uri("/api/replay/health").headers(headers -> headers.setBearerAuth(ADMIN_TOKEN))
                .cookie("fixture", "cookie").exchange().expectStatus().isOk()
                .expectBody().jsonPath("$.kafka.reachable").isEqualTo(true);
    }

    @Test
    void replaySessionExpiryReplacesUntrustedHeaderWithJwtExpiry() {
        var headers = new HttpHeaders();
        headers.setOrigin("http://127.0.0.1:5173");
        headers.add("Cookie", "guoyuan_ws=" + ACCESS_TOKEN);
        headers.add("X-Guoyuan-Session-Expires-At", "9999999999999");
        headers.add("X-Guoyuan-Session-Expires-At", "0");
        var received = new java.util.concurrent.atomic.AtomicReference<String>();
        new ReactorNettyWebSocketClient().execute(URI.create("ws://127.0.0.1:" + port + "/ws/replay"), headers,
                session -> session.receive().next().doOnNext(message -> received.set(message.getPayloadAsText())).then())
                .block(Duration.ofSeconds(10));
        assertThat(received.get()).isEqualTo(EXPIRES_AT.toEpochMilli() + "|null|null");
    }

    @Test
    void replayControlRequiresAuthentication() {
        for (String path : List.of("/api/replay/start", "/api/replay/reset")) {
            gateway.post().uri(path).exchange().expectStatus().isUnauthorized();
            for (String token : List.of(ACCESS_TOKEN, DEMO_TOKEN, ADMIN_TOKEN)) {
                gateway.post().uri(path).headers(headers -> headers.setBearerAuth(token))
                        .exchange().expectStatus().isOk();
            }
        }
    }

    @Test
    void dataAndOperationsRoutesRequireAdministrator() {
        for (String path : ADMIN_PATHS) {
            gateway.get().uri(path).exchange().expectStatus().isUnauthorized();
            for (String token : List.of(ACCESS_TOKEN, DEMO_TOKEN)) {
                gateway.get().uri(path).headers(headers -> headers.setBearerAuth(token))
                        .exchange().expectStatus().isForbidden();
            }
            gateway.get().uri(path).headers(headers -> headers.setBearerAuth(ADMIN_TOKEN))
                    .cookie("fixture", "cookie").exchange().expectStatus().isOk();
        }
    }

    @Test
    void prometheusQueryPreservesParametersAndStripsCredentials() {
        for (String endpoint : List.of("query", "query_range")) {
            gateway.get().uri("/api/monitoring/prometheus/" + endpoint + "?query=up")
                    .headers(headers -> headers.setBearerAuth(ADMIN_TOKEN)).cookie("fixture", "cookie")
                    .exchange().expectStatus().isOk().expectBody().jsonPath("$.query").isEqualTo("query=up");
        }
        gateway.get().uri("/api/monitoring/prometheus/targets")
                .headers(headers -> headers.setBearerAuth(ADMIN_TOKEN)).exchange().expectStatus().isNotFound();
    }

    @Test
    void graphqlUpstreamReceivesOnlyTheVerifiedRole() {
        for (String token : List.of(ACCESS_TOKEN, DEMO_TOKEN, ADMIN_TOKEN)) {
            gateway.post().uri("/api/data/graphql").headers(headers -> {
                        headers.setBearerAuth(token);
                        headers.add("X-Guoyuan-Administrator", "true");
                        headers.add("X-Guoyuan-Administrator", "false");
                    }).bodyValue("{}").exchange().expectStatus().isOk()
                    .expectBody().jsonPath("$.administrator").isEqualTo(String.valueOf(ADMIN_TOKEN.equals(token)));
        }
    }

    @Test
    void bothLoginsShareTheSameSentinelRouteLimit() {
        Set<GatewayFlowRule> originalRules = GatewayRuleManager.getRules();
        try {
            GatewayRuleManager.loadRules(Set.of(new GatewayFlowRule("auth-login").setCount(0)));
            gateway.post().uri("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                    .bodyValue(new Credentials("fixture-user", "fixture-password"))
                    .exchange().expectStatus().isEqualTo(429)
                    .expectBody().jsonPath("$.message").isEqualTo("Too many requests");
            gateway.post().uri("/api/auth/demo").exchange().expectStatus().isEqualTo(429)
                    .expectBody().jsonPath("$.message").isEqualTo("Too many requests");
            gateway.get().uri("/api/auth/login-options").exchange().expectStatus().isOk();
        } finally {
            GatewayRuleManager.loadRules(originalRules);
        }
    }

    private record Credentials(String username, String password) {}

    private record LoginResponse(String accessToken) {}

    @TestConfiguration(proxyBeanMethods = false)
    static class FixtureConfiguration {

        @Bean
        Upstream upstream() throws IOException {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/api/auth/login", request ->
                    respond(request, "{\"accessToken\":\"" + ACCESS_TOKEN + "\"}"));
            server.createContext("/api/auth/demo", request ->
                    respond(request, "{\"accessToken\":\"" + DEMO_TOKEN + "\"}"));
            server.createContext("/api/auth/logout", request -> {
                try (request) {
                    assertThat(request.getRequestMethod()).isEqualTo("POST");
                    assertThat(request.getRequestHeaders().getFirst("Authorization")).isNull();
                    request.getResponseHeaders().set("Set-Cookie", "guoyuan_ws=; Max-Age=0; Path=/ws; HttpOnly; SameSite=Strict");
                    request.sendResponseHeaders(204, -1);
                }
            });
            server.createContext("/api/auth/login-options", request -> respond(request, "{\"demoLoginEnabled\":true}"));
            server.createContext("/api/data/graphql", request -> {
                var role = request.getRequestHeaders().get("X-Guoyuan-Administrator");
                assertThat(role).hasSize(1);
                respond(request, "{\"administrator\":\"" + role.getFirst() + "\"}");
            });
            server.createContext("/api/data/assets", request -> respond(request, "[{\"assetId\":\"1\"}]"));
            server.createContext("/api/stream/news/recent", request -> {
                assertThat(request.getRequestHeaders().getFirst("Authorization")).isNull();
                respond(request, "[{\"event_id\":\"fixture\"}]");
            });
            server.createContext("/api/stream/health", request -> {
                assertThat(request.getRequestURI().getPath()).isEqualTo("/api/stream/health");
                assertThat(request.getRequestMethod()).isEqualTo("GET");
                assertThat(request.getRequestHeaders().getFirst("Authorization")).isNull();
                assertThat(request.getRequestHeaders().getFirst("Cookie")).isNull();
                respond(request, "{\"kafka\":{\"reachable\":true}}");
            });
            for (String path : ADMIN_PATHS) {
                if (path.startsWith("/api/data/")) {
                    server.createContext(path, request -> respond(request, "{}"));
                }
            }
            for (String path : List.of("/start", "/reset")) {
                server.createContext(path, request -> {
                    assertThat(request.getRequestMethod()).isEqualTo("POST");
                    assertThat(request.getRequestHeaders().getFirst("Authorization")).isNull();
                    respond(request, "{}");
                });
            }
            for (String endpoint : List.of("query", "query_range")) {
                server.createContext("/api/v1/" + endpoint, request -> {
                    assertThat(request.getRequestURI().getPath()).isEqualTo("/api/v1/" + endpoint);
                    assertThat(request.getRequestMethod()).isEqualTo("GET");
                    assertThat(request.getRequestHeaders().getFirst("Authorization")).isNull();
                    assertThat(request.getRequestHeaders().getFirst("Cookie")).isNull();
                    respond(request, "{\"query\":\"" + request.getRequestURI().getQuery() + "\"}");
                });
            }
            server.start();
            return new Upstream(server);
        }

        @Bean(destroyMethod = "disposeNow")
        DisposableServer replaySocket() {
            return reactor.netty.http.server.HttpServer.create().host("127.0.0.1").port(0)
                    .route(routes -> routes.ws("/ws/replay", (in, out) -> {
                        var headers = in.headers();
                        return out.sendString(Mono.just(String.join(",", headers.getAll("X-Guoyuan-Session-Expires-At"))
                                + "|" + headers.get("Authorization") + "|" + headers.get("Cookie")));
                    })).bindNow();
        }

        @Bean
        DynamicPropertyRegistrar serviceDiscovery(Upstream upstream, DisposableServer replaySocket) {
            return registry -> {
                registry.add("spring.cloud.discovery.client.simple.instances.auth-service[0].uri", upstream::url);
                registry.add("guoyuan.replay.feed-url", upstream::url);
                registry.add("guoyuan.replay.control-url", upstream::url);
                registry.add("GUOYUAN_PROMETHEUS_URL", upstream::url);
                registry.add("guoyuan.replay.socket-url", () -> "ws://127.0.0.1:" + replaySocket.port());
                registry.add("spring.cloud.discovery.client.simple.instances.data-service[0].uri", upstream::url);
            };
        }

        private static void respond(HttpExchange request, String json) throws IOException {
            try (request) {
                request.getRequestBody().readAllBytes();
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                request.getResponseHeaders().set("Content-Type", "application/json");
                request.sendResponseHeaders(200, bytes.length);
                request.getResponseBody().write(bytes);
            }
        }
    }

    private record Upstream(HttpServer server) implements AutoCloseable {
        String url() {
            return "http://127.0.0.1:" + server.getAddress().getPort();
        }

        @Override
        public void close() {
            server.stop(0);
        }
    }
}
