package com.guoyuan.market.auth;

import java.sql.Timestamp;
import java.util.Optional;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
class UserAccountRepository {

    private final JdbcClient mysql;

    UserAccountRepository(JdbcClient mysql) {
        this.mysql = mysql;
    }

    Optional<UserAccount> findByUsername(String username) {
        return mysql.sql("""
                SELECT id, username, password_hash, role, created_at
                FROM user_account WHERE username = :username
                """)
                .param("username", username)
                .query((row, rowNumber) -> new UserAccount(row.getString("id"), row.getString("username"),
                        row.getString("password_hash"), UserAccount.Role.valueOf(row.getString("role")),
                        row.getTimestamp("created_at").toInstant()))
                .optional();
    }

    boolean hasAdministrator() {
        return mysql.sql("SELECT EXISTS (SELECT 1 FROM user_account WHERE role = 'ADMIN')")
                .query(Boolean.class)
                .single();
    }

    void insert(UserAccount account) {
        mysql.sql("""
                INSERT INTO user_account (id, username, password_hash, role, created_at)
                VALUES (:id, :username, :passwordHash, :role, :createdAt)
                """)
                .param("id", account.id())
                .param("username", account.username())
                .param("passwordHash", account.passwordHash())
                .param("role", account.role().name())
                .param("createdAt", Timestamp.from(account.createdAt()))
                .update();
    }
}
