package org.guoyuan.features;

import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Each replica rebuilds its bounded recent feed from the news partition. */
@RestController
class NewsBridge {
    private static final Logger log = LoggerFactory.getLogger(NewsBridge.class);
    private static final TopicPartition FEED = new TopicPartition("news.received", 0);
    private static final int LIMIT = 50;
    private final LinkedHashMap<String, JsonNode> recent = new LinkedHashMap<>();
    private final Updates updates;
    private final ObjectMapper json;
    private volatile boolean running;
    private Thread reader;
    private long round;

    NewsBridge(Updates updates, ObjectMapper json) {
        this.updates = updates;
        this.json = json;
    }

    @GetMapping(value="/api/stream/news/recent", produces="application/json")
    synchronized List<JsonNode> recent() {
        if (updates.roundsEnabled()) updates.monitorRound();
        alignRound();
        return List.copyOf(recent.reversed().values());
    }

    private void alignRound() {
        long current = updates.round();
        if (round == current) return;
        recent.clear();
        round = current;
    }

    synchronized boolean remember(String key, String payload) {
        var event = json.readTree(payload);
        if (!event.isObject() || key == null || !key.matches("[a-f0-9]{64}")
                || !event.path("event_id").isString() || !key.equals(event.path("event_id").asString())
                || !event.path("replay").isBoolean() || !event.path("replay").asBoolean()) {
            throw new IllegalArgumentException("Invalid replay news event");
        }
        for (String field : List.of("trade_date", "published_at", "source", "source_record_key", "title", "summary")) {
            if (!event.path(field).isString() || event.path(field).asString().isBlank()) {
                throw new IllegalArgumentException("Invalid news " + field);
            }
        }
        LocalDate.parse(event.path("trade_date").asString());
        if (!Set.of("high", "medium", "info").contains(event.path("alert_level").asString())
                || !Set.of("strong_negative", "negative", "neutral", "positive").contains(event.path("sentiment").asString())) {
            throw new IllegalArgumentException("Invalid news classification");
        }
        for (String field : List.of("matched_keywords", "asset_ids", "wind_codes")) {
            var values = event.path(field);
            if (!values.isArray()) throw new IllegalArgumentException("Invalid news " + field);
            for (var value : values) {
                if (!value.isString()) throw new IllegalArgumentException("Invalid news " + field);
            }
        }
        if (updates.roundsEnabled() && !updates.acceptRound(event.path("replay_round").asLong(0))) return false;
        alignRound();
        if (recent.containsKey(key)) return false;
        recent.put(key, event);
        if (recent.size() > LIMIT) recent.pollFirstEntry();
        return true;
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        if (Boolean.parseBoolean(System.getenv("GUOYUAN_PRECOMPUTED_FEATURES"))) return;
        running = true;
        reader = Thread.ofPlatform().name("workbench-replay-news").start(this::consume);
    }

    private void consume() {
        var config = Map.<String, Object>of("bootstrap.servers", "kafka:9092", "enable.auto.commit", false,
                "auto.offset.reset", "earliest", "max.poll.records", 128);
        while (running) {
            try (var kafka = new KafkaConsumer<>(config, new StringDeserializer(), new StringDeserializer())) {
                kafka.assign(List.of(FEED));
                kafka.seekToBeginning(List.of(FEED));
                long historicalEnd = kafka.endOffsets(List.of(FEED)).get(FEED);
                // Rebuild from scratch so retrying after an interrupted historical read yields the same ring.
                synchronized (this) { recent.clear(); }
                boolean caughtUp = historicalEnd == 0;
                while (running) {
                    var records = kafka.poll(Duration.ofMillis(250));
                    for (var record : records) {
                        if (!caughtUp && record.offset() >= historicalEnd) {
                            publishRecent();
                            caughtUp = true;
                        }
                        try {
                            if (remember(record.key(), record.value()) && caughtUp) updates.news(record.value());
                        } catch (RuntimeException failure) {
                            log.warn("Invalid replay news at offset {}", record.offset());
                        }
                    }
                    if (!caughtUp && kafka.position(FEED) >= historicalEnd) {
                        publishRecent();
                        caughtUp = true;
                    }
                }
            } catch (RuntimeException failure) {
                if (!running) return;
                log.warn("Retrying replay news after {}", failure.getClass().getSimpleName());
                try { Thread.sleep(1000); } catch (InterruptedException ignored) { return; }
            }
        }
    }

    private void publishRecent() {
        // A client may connect during reconstruction. Send at most the current ring, oldest first.
        for (var event : recent().reversed()) updates.news(json.writeValueAsString(event));
    }

    @PreDestroy
    void stop() throws InterruptedException {
        running = false;
        if (reader != null) {
            reader.interrupt();
            reader.join(2000);
        }
    }
}
