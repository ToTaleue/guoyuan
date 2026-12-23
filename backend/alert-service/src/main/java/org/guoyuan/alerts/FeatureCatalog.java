package org.guoyuan.alerts;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Metadata registration is independent of whether a volatility policy is mounted. */
@RestController
class FeatureCatalog implements ApplicationRunner {
    private final JdbcTemplate db;
    private final ObjectMapper json;

    FeatureCatalog(JdbcTemplate db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    static JsonNode definitions(ObjectMapper json) throws Exception {
        try (var resource = FeatureCatalog.class.getResourceAsStream("/feature-catalog.json")) {
            var versions = json.readTree(resource);
            Policy.require(versions.has("guoyuan-daily-v1"), "Missing model feature version");
            for (var version : versions.properties()) {
                Policy.require(version.getKey().matches("[a-z0-9/-]{1,128}") && version.getValue().isArray()
                        && !version.getValue().isEmpty(), "Invalid version");
                var keys = new HashSet<String>();
                for (var item : version.getValue()) {
                    var key = item.required("key").asString();
                    Policy.require(key.matches("[a-z0-9_]{1,64}") && keys.add(key)
                            && item.required("warmup").asInt() > 0, "Invalid feature key or warmup");
                    for (var field : List.of("label", "family", "scope", "unit", "formula"))
                        Policy.require(!item.required(field).asString().isBlank(), "Missing " + field);
                }
            }
            var factors = versions.required("guoyuan-daily-v1/" + Policy.VERSION).valueStream()
                    .map(f -> f.required("key").asString()).toList();
            Policy.require(factors.equals(Policy.FIELDS), "Risk factor order changed");
            return versions;
        }
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) throws Exception {
        var rows = new ArrayList<Object[]>();
        for (var entry : definitions(json).properties()) {
            var version = entry.getKey();
            var keys = entry.getValue().valueStream().map(item -> item.required("key").asString()).toList();
            var factors = json.writeValueAsString(keys);
            db.update("""
                    INSERT INTO feature_version(version_id,factors) VALUES (?,?)
                    ON DUPLICATE KEY UPDATE version_id = version_id
                    """, version, factors);
            String stored = db.queryForObject("SELECT factors FROM feature_version WHERE version_id=?",
                    String.class, version);
            Policy.require(json.readTree(factors).equals(json.readTree(stored)), "New version required: " + version);
            int ordinal = 0;
            for (var item : entry.getValue()) {
                var body = json.writeValueAsString(item);
                rows.add(new Object[]{version, item.required("key").asString(), ordinal++, body,
                        Policy.sha(body.getBytes(StandardCharsets.UTF_8))});
            }
        }
        // An edit of an immutable definition must use a new version. Preserve operators' listing choices.
        db.batchUpdate("""
                INSERT INTO feature_definition(version_id,feature_key,sort_index,definition,checksum)
                VALUES (?,?,?,?,?) AS incoming ON DUPLICATE KEY UPDATE checksum =
                IF(feature_definition.checksum=incoming.checksum,feature_definition.checksum,NULL)
                """, rows);
    }

    @GetMapping("/catalog")
    public List<Map<String, Object>> list() {
        return db.query("""
                SELECT f.version_id, f.definition, f.listed, f.checksum,
                       COALESCE(c.revision, 0), UNIX_TIMESTAMP(c.changed_at) * 1000
                FROM feature_definition f
                LEFT JOIN (
                    SELECT version_id, feature_key, MAX(revision) AS revision, MAX(changed_at) AS changed_at
                    FROM feature_listing_change GROUP BY version_id, feature_key
                ) c USING (version_id, feature_key)
                ORDER BY f.version_id, f.sort_index
                """, (rs, n) -> {
            var item = new LinkedHashMap<String, Object>();
            item.put("version_id", rs.getString(1));
            item.put("definition", json.readTree(rs.getString(2)));
            item.put("listed", rs.getBoolean(3));
            item.put("checksum", rs.getString(4));
            item.put("listing_revision", rs.getLong(5));
            long timestamp = rs.getLong(6);
            item.put("listing_changed_at", rs.wasNull() ? null : Instant.ofEpochMilli(timestamp).toString());
            return item;
        });
    }
}
