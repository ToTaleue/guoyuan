package com.guoyuan.market.auth;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.crypto.password.Pbkdf2PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
class AuthService implements ApplicationRunner {

    private static final int MAX_USERNAME_LENGTH = 64;
    private static final int MIN_PASSWORD_LENGTH = 15;
    private static final int MAX_PASSWORD_LENGTH = 256;

    private final UserAccountRepository accounts;
    private final AuthProperties properties;
    private final PasswordEncoder passwordEncoder = Pbkdf2PasswordEncoder.defaultsForSpringSecurity_v5_8();
    private final String unknownAccountHash = passwordEncoder.encode(UUID.randomUUID().toString());

    AuthService(UserAccountRepository accounts, AuthProperties properties) {
        this.accounts = accounts;
        this.properties = properties;
    }

    UserAccount authenticate(String username, String password) {
        if (!validUsername(username) || !validPassword(password)) {
            throw invalidCredentials();
        }
        var account = accounts.findByUsername(username);
        String passwordHash = account.map(UserAccount::passwordHash).orElse(unknownAccountHash);
        if (!passwordEncoder.matches(password, passwordHash) || account.isEmpty()) {
            throw invalidCredentials();
        }
        return account.get();
    }

    UserAccount createAccount(String username, String password) {
        if (!validUsername(username) || !validPassword(password)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Username must contain 1 to 64 characters and password must contain 15 to 256 characters");
        }
        try {
            return insert(username, password, UserAccount.Role.USER);
        } catch (DuplicateKeyException exception) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Username is already in use");
        }
    }

    @Override
    public void run(ApplicationArguments args) {
        if (accounts.hasAdministrator()) {
            return;
        }
        String username = properties.adminUsername();
        String password = properties.adminPassword();
        if (!validUsername(username) || !validPassword(password)) {
            throw new IllegalStateException("Set GUOYUAN_AUTH_ADMIN_USERNAME (1 to 64 characters) and "
                    + "GUOYUAN_AUTH_ADMIN_PASSWORD (15 to 256 characters) to initialize the first administrator");
        }
        try {
            insert(username, password, UserAccount.Role.ADMIN);
        } catch (DuplicateKeyException exception) {
            if (!accounts.hasAdministrator()) {
                throw new IllegalStateException("The configured administrator username is already in use", exception);
            }
        }
    }

    private UserAccount insert(String username, String password, UserAccount.Role role) {
        var account = new UserAccount(UUID.randomUUID().toString(), username, passwordEncoder.encode(password),
                role, Instant.now().truncatedTo(ChronoUnit.MICROS));
        accounts.insert(account);
        return account;
    }

    private static boolean validUsername(String username) {
        return username != null && !username.isBlank()
                && username.codePointCount(0, username.length()) <= MAX_USERNAME_LENGTH;
    }

    private static boolean validPassword(String password) {
        if (password == null || password.isBlank()) {
            return false;
        }
        int length = password.codePointCount(0, password.length());
        return length >= MIN_PASSWORD_LENGTH && length <= MAX_PASSWORD_LENGTH;
    }

    private static ResponseStatusException invalidCredentials() {
        return new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid credentials");
    }
}
