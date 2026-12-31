package com.guoyuan.market.auth;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.security.oauth2.jwt.JwtException;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "server.address=127.0.0.1",
        "spring.datasource.url=jdbc:h2:mem:authfixture;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.sql.init.schema-locations=classpath:auth-fixture.sql",
        "spring.sql.init.mode=always",
        "spring.cloud.nacos.discovery.enabled=false",
        "spring.cloud.service-registry.auto-registration.enabled=false",
        "guoyuan.auth.admin-username=fixture-admin",
        "guoyuan.auth.admin-password=fixture-admin-password"
})
class AuthApiTest {
    @LocalServerPort int port;
    @Autowired UserAccountRepository accounts;
    @Autowired AuthService service;
    @Autowired AuthTokens tokens;
    private final HttpClient http = HttpClient.newHttpClient();
    private final JsonMapper json = JsonMapper.builder().build();

    @Test
    void demoLoginIsDisabledByDefault() throws Exception {
        var options = http.send(HttpRequest.newBuilder(uri("login-options")).GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(options.statusCode()).isEqualTo(200);
        assertThat(options.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(json.readTree(options.body()).path("demoLoginEnabled").asBoolean(true)).isFalse();

        var demo = http.send(HttpRequest.newBuilder(uri("demo")).POST(HttpRequest.BodyPublishers.noBody()).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(demo.statusCode()).isEqualTo(403);
        assertThat(demo.headers().firstValue("Set-Cookie")).isEmpty();
        assertThat(json.readTree(demo.body()).has("accessToken")).isFalse();
    }

    @Test
    void administratorCanCreateOnlyOrdinaryAccountsAndPasswordsAreHashed() throws Exception {
        var admin = login("fixture-admin", "fixture-admin-password");
        assertThat(admin.statusCode()).isEqualTo(200);
        assertThat(admin.headers().firstValue("Set-Cookie").orElseThrow())
                .contains("HttpOnly", "Secure", "SameSite=Strict", "Path=/ws");
        assertThat(admin.headers().firstValue("Cache-Control")).contains("no-store");
        String adminToken = token(admin);
        var created = post("accounts", "ordinary", "fixture-user-password", adminToken);
        assertThat(created.statusCode()).isEqualTo(201);
        assertThat(json.readTree(created.body()).path("role").asString()).isEqualTo("USER");
        assertThat(created.body()).doesNotContain("password", "passwordHash");
        var user = accounts.findByUsername("ordinary").orElseThrow();
        assertThat(user.passwordHash()).isNotEqualTo("fixture-user-password");
        var userToken = token(login("ordinary", "fixture-user-password"));
        assertThat(tokens.decoder().decode(userToken).getClaimAsStringList("permissions"))
                .containsExactly("alert:write");
        assertThat(post("accounts", "forbidden", "fixture-user-password", userToken).statusCode()).isEqualTo(403);
        assertThat(post("accounts", "forbidden", "fixture-user-password", null).statusCode()).isEqualTo(401);
        assertThat(post("accounts", "ordinary", "fixture-user-password", adminToken).statusCode()).isEqualTo(409);
        assertThat(post("accounts", "short", "short", adminToken).statusCode()).isEqualTo(400);
        assertThat(accounts.findByUsername("forbidden")).isEmpty();
        service.run(null);
        assertThat(accounts.findByUsername("fixture-admin")).isPresent();
    }

    @Test
    void logoutClearsTheWebSocketCookieEvenWithoutAValidToken() throws Exception {
        var logout = http.send(HttpRequest.newBuilder(uri("logout"))
                        .header("Sec-Fetch-Site", "same-origin")
                        .header("Authorization", "Bearer expired-token")
                        .POST(HttpRequest.BodyPublishers.noBody()).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(logout.statusCode()).isEqualTo(204);
        assertThat(logout.headers().firstValue("Set-Cookie").orElseThrow())
                .contains("guoyuan_ws=;", "Max-Age=0", "HttpOnly", "Secure", "SameSite=Strict", "Path=/ws");
        assertThat(logout.headers().firstValue("Cache-Control")).contains("no-store");
        var crossSite = http.send(HttpRequest.newBuilder(uri("logout"))
                        .header("Sec-Fetch-Site", "cross-site")
                        .POST(HttpRequest.BodyPublishers.noBody()).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(crossSite.statusCode()).isEqualTo(403);
        assertThat(crossSite.headers().firstValue("Set-Cookie")).isEmpty();
    }

    @Test
    void invalidCredentialsAndSqlInjectionAreRejected() throws Exception {
        assertThat(login("fixture-admin", "fixture-wrong-password").statusCode()).isEqualTo(401);
        assertThat(login("' OR 1=1 --", "fixture-admin-password").statusCode()).isEqualTo(401);
        assertThat(login("fixture-admin", "short").statusCode()).isEqualTo(401);
        var jwks = http.send(HttpRequest.newBuilder(uri("jwks")).GET().build(), HttpResponse.BodyHandlers.ofString());
        assertThat(jwks.statusCode()).isEqualTo(200);
        var key = json.readTree(jwks.body()).path("keys").path(0);
        assertThat(key.path("kty").asString()).isEqualTo("RSA");
        assertThat(key.has("d")).isFalse();
        assertThat(key.has("p")).isFalse();
    }

    @Test
    void tokenWithDifferentSigningKeyCannotBeUsed() throws Exception {
        var other = new AuthTokens(new AuthProperties("", "", Duration.ofMinutes(1),
                "guoyuan-auth", "guoyuan-market", true, false));
        String forged = other.issue(new UserAccount("fixture", "fixture", "", UserAccount.Role.ADMIN, Instant.now()));
        assertThatThrownBy(() -> tokens.decoder().decode(forged)).isInstanceOf(JwtException.class);
        assertThat(post("accounts", "forged", "fixture-user-password", forged).statusCode()).isEqualTo(401);
    }

    private HttpResponse<String> login(String username, String password) throws Exception {
        return post("login", username, password, null);
    }

    private String token(HttpResponse<String> response) {
        assertThat(response.statusCode()).isEqualTo(200);
        return json.readTree(response.body()).path("accessToken").asString();
    }

    private HttpResponse<String> post(String path, String username, String password, String token) throws Exception {
        var request = HttpRequest.newBuilder(uri(path)).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(Map.of("username", username, "password", password))));
        if (token != null) request.header("Authorization", "Bearer " + token);
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    private URI uri(String path) {
        return URI.create("http://127.0.0.1:" + port + "/api/auth/" + path);
    }
}
