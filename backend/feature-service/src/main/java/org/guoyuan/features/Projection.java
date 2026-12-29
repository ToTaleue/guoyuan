package org.guoyuan.features;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class Projection {
    static final String KEY = "guoyuan:replay:daily:v1";
    static final Duration TTL = Duration.ofSeconds(15);
    private static final Logger log = LoggerFactory.getLogger(Projection.class);

    record Snapshot(String source, JsonNode assets) {}

    private final Warehouse db;
    private final StringRedisTemplate cache;
    private final ObjectMapper json;
    private final Updates updates;
    private String published;
    private JsonNode snapshotParts;
    private Instant lastFullRefresh = Instant.MIN;
    volatile Instant lastRefresh;
    volatile boolean warehouseUp, redisUp;

    Projection(Warehouse db, StringRedisTemplate cache, ObjectMapper json, Updates updates) {
        this.db = db;
        this.cache = cache;
        this.json = json;
        this.updates = updates;
    }

    Snapshot latest() {
        try {
            String hit = cache.opsForValue().get(KEY);
            if (hit != null) return new Snapshot("redis", json.readTree(hit));
        } catch (RuntimeException e) {
            redisUp = false;
        }
        return new Snapshot("clickhouse", json.readTree(refresh()));
    }

    // Do not let a slow cache-miss read overwrite a more recent scheduled snapshot.
    synchronized String refresh() {
        List<JsonNode> rows = db.latest();
        var payload = json.writeValueAsString(rows);
        warehouseUp = true;
        lastFullRefresh = lastRefresh = Instant.now();
        try {
            cache.opsForValue().set(KEY, payload, TTL);
            redisUp = true;
        } catch (RuntimeException e) {
            if (redisUp) log.warn("Redis unavailable, using ClickHouse directly");
            redisUp = false;
        }
        if (!payload.equals(published)) {
            updates.publish(payload, rows);
            published = payload;
        }
        return payload;
    }

    @Scheduled(fixedDelayString = "${guoyuan.replay.snapshot-delay-ms:2000}")
    synchronized void project() {
        try {
            // Read the marker before the rows so inserts during a refresh trigger the next refresh.
            JsonNode parts = db.replaySnapshotParts();
            Instant now = Instant.now();
            if (parts == null || !parts.equals(snapshotParts) || !now.isBefore(lastFullRefresh.plus(TTL.dividedBy(3)))) {
                refresh();
                snapshotParts = parts;
            } else {
                warehouseUp = true;
                lastRefresh = now;
            }
        } catch (RuntimeException failure) {
            if (warehouseUp) log.warn("Cannot update snapshot: {}", failure.getClass().getSimpleName());
            warehouseUp = false;
        }
    }
}
