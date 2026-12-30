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
    private final ReplayQuotes replay;
    private Instant lastMarketRequest = Instant.MIN;
    private Instant lastMarketProbe = Instant.MIN;
    private String published;
    private JsonNode snapshotParts;
    private Instant lastFullRefresh = Instant.MIN;
    volatile Instant lastRefresh;
    volatile boolean warehouseUp, redisUp;

    Projection(Warehouse db, StringRedisTemplate cache, ObjectMapper json, Updates updates, ReplayQuotes replay) {
        this.db = db;
        this.cache = cache;
        this.json = json;
        this.updates = updates;
        this.replay = replay;
    }

    Snapshot marketLatest() {
        if (replay.enabled()) {
            synchronized (this) {
                boolean wasIdle = slowMarketPolling(Instant.now());
                lastMarketRequest = Instant.now();
                if (wasIdle) project();
            }
        }
        return latest();
    }

    JsonNode replayLatest() {
        if (replay.enabled()) {
            var rows = replay.snapshot();
            if (updates.roundsEnabled() || !rows.isEmpty()) return json.valueToTree(rows);
        }
        var quotes = json.createArrayNode();
        Iterable<JsonNode> assets = updates.roundsEnabled() ? db.latest(updates.round()) : latest().assets();
        for (var row : assets) quotes.add(updates.quote(row));
        return quotes;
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
        List<JsonNode> rows = updates.roundsEnabled() ? db.latest(updates.round()) : db.latest();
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
            if (replay.enabled()) {
                if (!updates.roundsEnabled()) replay.hydrate(rows);
                updates.publishMarket(payload);
            } else {
                updates.publish(payload, rows);
            }
            published = payload;
        }
        return payload;
    }

    private boolean slowMarketPolling(Instant now) {
        return replay.enabled() && !updates.hasMarketListeners() && !now.isBefore(lastMarketRequest.plus(TTL));
    }

    @Scheduled(fixedDelayString = "${guoyuan.replay.snapshot-delay-ms:2000}")
    synchronized void project() {
        Instant now = Instant.now();
        if (slowMarketPolling(now) && now.isBefore(lastMarketProbe.plusSeconds(2))) return;
        lastMarketProbe = now;
        try {
            // Read the marker before the rows so inserts during a refresh trigger the next refresh.
            JsonNode parts = db.replaySnapshotParts();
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
