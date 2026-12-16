package com.guoyuan.market.auth;

import java.time.Instant;
import java.util.List;

record UserAccount(String id, String username, String passwordHash, Role role, Instant createdAt) {

    enum Role {
        USER(List.of("alert:write")),
        ADMIN(List.of("alert:write", "account:manage"));

        private final List<String> permissions;

        Role(List<String> permissions) {
            this.permissions = permissions;
        }

        List<String> permissions() {
            return permissions;
        }
    }
}
