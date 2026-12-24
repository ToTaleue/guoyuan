package com.guoyuan.market.auth;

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
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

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
        String token = tokens.issue(account);
        ResponseCookie cookie = ResponseCookie.from("guoyuan_ws", token)
                .httpOnly(true)
                .secure(properties.secureCookie())
                .sameSite("Strict")
                .path("/ws")
                .maxAge(properties.ttl())
                .build();
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .header(HttpHeaders.SET_COOKIE, cookie.toString())
                .body(new LoginResponse(token, "Bearer", properties.ttl().toSeconds(),
                        List.of(account.role().name())));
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

    record LoginResponse(String accessToken, String tokenType, long expiresIn, List<String> roles) {
    }

    record AccountResponse(String id, String username, String role, Instant createdAt) {
    }
}
