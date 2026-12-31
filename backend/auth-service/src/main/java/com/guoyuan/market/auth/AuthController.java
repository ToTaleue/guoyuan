package com.guoyuan.market.auth;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/auth")
class AuthController {

    private final AuthService accounts;
    private final AuthTokens tokens;
    private final AuthProperties properties;

    AuthController(AuthService accounts, AuthTokens tokens, AuthProperties properties) {
        this.accounts = accounts;
        this.tokens = tokens;
        this.properties = properties;
    }

    @PostMapping("/login")
    ResponseEntity<LoginResponse> login(@RequestBody Credentials request) {
        UserAccount account = accounts.authenticate(request.username(), request.password());
        return issueSessionResponse(tokens.issue(account), List.of(account.role().name()));
    }

    @GetMapping("/login-options")
    ResponseEntity<LoginOptions> loginOptions() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(new LoginOptions(properties.demoLoginEnabled()));
    }

    @PostMapping("/demo")
    ResponseEntity<LoginResponse> demo(@RequestHeader(value = "Sec-Fetch-Site", required = false) String fetchSite) {
        if (!properties.demoLoginEnabled()) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Demo login is disabled");
        }
        requireSameOrigin(fetchSite);
        return issueSessionResponse(tokens.issueDemoViewer(), List.of(UserAccount.Role.USER.name()));
    }

    @PostMapping("/logout")
    ResponseEntity<Void> logout(@RequestHeader(value = "Sec-Fetch-Site", required = false) String fetchSite) {
        requireSameOrigin(fetchSite);
        return ResponseEntity.noContent()
                .cacheControl(CacheControl.noStore())
                .header(HttpHeaders.SET_COOKIE, sessionCookie("", Duration.ZERO).toString())
                .build();
    }

    private static void requireSameOrigin(String fetchSite) {
        // A cross-origin browser can submit a bodyless POST even without CORS access.
        if (fetchSite != null && !"same-origin".equals(fetchSite) && !"none".equals(fetchSite)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Requires a same-origin browser request");
        }
    }

    private ResponseCookie sessionCookie(String token, Duration maxAge) {
        return ResponseCookie.from("guoyuan_ws", token)
                .httpOnly(true)
                .secure(properties.secureCookie())
                .sameSite("Strict")
                .path("/ws")
                .maxAge(maxAge)
                .build();
    }

    private ResponseEntity<LoginResponse> issueSessionResponse(String token, List<String> roles) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .header(HttpHeaders.SET_COOKIE, sessionCookie(token, properties.ttl()).toString())
                .body(new LoginResponse(token, "Bearer", properties.ttl().toSeconds(), roles));
    }

    @PostMapping("/accounts")
    @SecurityRequirement(name = "bearerAuth")
    ResponseEntity<AccountResponse> createAccount(@RequestBody Credentials request) {
        UserAccount account = accounts.createAccount(request.username(), request.password());
        return ResponseEntity.status(HttpStatus.CREATED)
                .cacheControl(CacheControl.noStore())
                .body(new AccountResponse(account.id(), account.username(), account.role().name(), account.createdAt()));
    }

    @GetMapping("/jwks")
    ResponseEntity<Map<String, Object>> jwks() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(tokens.jwks());
    }

    record Credentials(String username, String password) {
    }

    record LoginOptions(boolean demoLoginEnabled) {
    }

    record LoginResponse(String accessToken, String tokenType, long expiresIn, List<String> roles) {
    }

    record AccountResponse(String id, String username, String role, Instant createdAt) {
    }
}
