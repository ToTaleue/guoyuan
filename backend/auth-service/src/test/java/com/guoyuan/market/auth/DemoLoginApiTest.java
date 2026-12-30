package com.guoyuan.market.auth;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "server.address=127.0.0.1",
        "spring.datasource.url=jdbc:h2:mem:demologinfixture;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.sql.init.schema-locations=classpath:auth-fixture.sql",
        "spring.sql.init.mode=always",
        "spring.cloud.nacos.discovery.enabled=false",
        "spring.cloud.service-registry.auto-registration.enabled=false",
        "guoyuan.auth.admin-username=fixture-admin",
        "guoyuan.auth.admin-password=fixture-admin-password",
        "guoyuan.auth.demo-login-enabled=true"
})
class DemoLoginApiTest {
    @LocalServerPort int port;
    @Autowired AuthTokens tokens;
    @Autowired AuthProperties properties;
    @Autowired UserAccountRepository accounts;
    private final HttpClient http = HttpClient.newHttpClient();
    private final JsonMapper json = JsonMapper.builder().build();

    @Test
    void demoLoginIssuesAReadOnlySessionWithoutCreatingAnAccount() throws Exception {
        var options = send(request("login-options").GET());
        assertThat(options.statusCode()).isEqualTo(200);
        assertThat(options.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(json.readTree(options.body())).isEqualTo(json.readTree("{\"demoLoginEnabled\":true}"));

        var demo = send(demoRequest().header("Sec-Fetch-Site", "same-origin"));
        assertThat(demo.statusCode()).isEqualTo(200);
        assertThat(demo.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(demo.headers().firstValue("Set-Cookie").orElseThrow())
                .startsWith("guoyuan_ws=").contains("HttpOnly", "Secure", "SameSite=Strict", "; Path=/ws;");
        var response = json.readTree(demo.body());
        assertThat(response.path("roles")).isEqualTo(json.readTree("[\"USER\"]"));
        assertThat(response.path("tokenType").asString()).isEqualTo("Bearer");
        assertThat(response.path("expiresIn").asLong()).isEqualTo(properties.ttl().toSeconds());
        assertThat(demo.body()).doesNotContain("password", properties.adminUsername());

        String token = response.path("accessToken").asString();
        var jwt = tokens.decoder().decode(token);
        assertThat(jwt.getHeaders()).containsEntry("alg", "RS256");
        assertThat(jwt.getSubject()).isEqualTo("demo-viewer");
        assertThat(jwt.getAudience()).containsExactly(properties.audience());
        assertThat(jwt.getClaimAsStringList("roles")).containsExactly("USER");
        assertThat(jwt.getClaimAsStringList("permissions")).isEmpty();
        assertThat(Duration.between(jwt.getIssuedAt(), jwt.getExpiresAt())).isEqualTo(properties.ttl());
        assertThat(jwt.getId()).isNotBlank();
        var second = send(demoRequest());
        assertThat(second.statusCode()).isEqualTo(200);
        assertThat(tokens.decoder().decode(json.readTree(second.body()).path("accessToken").asString()).getId())
                .isNotEqualTo(jwt.getId());
        assertThat(accounts.findByUsername("demo-viewer")).isEmpty();

        var forbidden = send(request("accounts").header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString("""
                        {"username":"ordinary","password":"fixture-user-password"}
                        """)));
        assertThat(forbidden.statusCode()).isEqualTo(403);
        assertThat(accounts.findByUsername("ordinary")).isEmpty();
    }

    @Test
    void crossOriginBrowserRequestsCannotReplaceTheSessionCookie() throws Exception {
        for (String site : new String[]{"cross-site", "same-site"}) {
            var response = send(demoRequest().header("Sec-Fetch-Site", site));
            assertThat(response.statusCode()).isEqualTo(403);
            assertThat(response.headers().firstValue("Set-Cookie")).isEmpty();
        }
    }

    private HttpRequest.Builder demoRequest() {
        return request("demo").POST(HttpRequest.BodyPublishers.noBody());
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/auth/" + path));
    }

    private HttpResponse<String> send(HttpRequest.Builder request) throws Exception {
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }
}
