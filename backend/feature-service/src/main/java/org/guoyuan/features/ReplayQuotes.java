package org.guoyuan.features;

import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class ReplayQuotes {
    private static final Logger log = LoggerFactory.getLogger(ReplayQuotes.class);
    private static final TopicPartition FEED = new TopicPartition("guoyuan.replay.quotes.v1", 0);
    private static final long BROADCAST_INTERVAL = TimeUnit.MILLISECONDS.toNanos(25);
    private static final long BURST_INTERVAL = TimeUnit.MILLISECONDS.toNanos(100);
    private static final long BURST_HOLD = TimeUnit.MILLISECONDS.toNanos(250);
    private static final int BURST_POLL_ROWS = 64;

    private record Asset(String batch, String code, String measure) {}
    private record Quote(LocalDate day, long revision, JsonNode row) {}

    private final Map<Asset, Quote> latest = new TreeMap<>(Comparator.comparing(Asset::batch)
            .thenComparing(Asset::code).thenComparing(Asset::measure));
    private final Updates updates;
    private final ObjectMapper json;
    private final boolean enabled;
    private Thread reader;
    private volatile boolean running;
    private boolean changed;
    private long round;
    private long lastBroadcast = System.nanoTime() - BURST_INTERVAL;
    private long lastBurst = lastBroadcast - BURST_HOLD;

    ReplayQuotes(Updates updates, ObjectMapper json, @Value("${guoyuan.replay.live-quotes-enabled:false}") boolean enabled) {
        this.updates = updates;
        this.json = json;
        this.enabled = enabled;
    }

    boolean enabled() { return enabled; }

    synchronized void hydrate(List<JsonNode> rows) {
        for (var row : rows) merge(row);
        publishIfDue(0);
    }

    private void alignRound() {
        long current = updates.round();
        if (round == current) return;
        latest.clear();
        round = current;
        changed = false;
    }

    synchronized void merge(JsonNode row) {
        if (!updates.acceptRound(row.path("replay_round").asLong(0))) return;
        alignRound();
        var key = new Asset(row.required("batch_id").asString(), row.required("wind_code").asString(),
                row.required("measure").asString());
        var day = LocalDate.parse(row.required("trade_date").asString());
        var revision = Long.parseUnsignedLong(row.required("revision").asString());
        var previous = latest.get(key);
        if (previous != null) {
            int date = day.compareTo(previous.day());
            if (date < 0 || date == 0 && Long.compareUnsigned(revision, previous.revision()) <= 0) return;
        }
        latest.put(key, new Quote(day, revision, updates.quote(row)));
        changed = true;
    }

    synchronized List<JsonNode> snapshot() {
        alignRound();
        return latest.values().stream().map(Quote::row).toList();
    }

    private synchronized void publishIfDue(int polledRows) {
        alignRound();
        long now = System.nanoTime();
        // A 39-asset demo seal fits in one ordinary poll. Slow sustained bursts to at most 10 snapshots/s.
        if (polledRows >= BURST_POLL_ROWS) lastBurst = now;
        long interval = now - lastBurst < BURST_HOLD ? BURST_INTERVAL : BROADCAST_INTERVAL;
        if (!changed || now - lastBroadcast < interval) return;
        if (updates.roundsEnabled()) updates.publishReplay(snapshot(), round);
        else updates.publishReplay(snapshot());
        lastBroadcast = now;
        changed = false;
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        if (!enabled) return;
        running = true;
        reader = Thread.ofPlatform().name("workbench-replay-quotes").start(this::consume);
    }

    private void consume() {
        var config = Map.<String, Object>of("bootstrap.servers", "kafka:9092", "enable.auto.commit", false,
                "auto.offset.reset", "earliest", "max.poll.records", 512);
        while (running) {
            try (var kafka = new KafkaConsumer<>(config, new StringDeserializer(), new StringDeserializer())) {
                // Each dashboard replica rebuilds its own state without joining a group or committing offsets.
                kafka.assign(List.of(FEED));
                kafka.seekToBeginning(List.of(FEED));
                while (running) {
                    var records = kafka.poll(Duration.ofMillis(25));
                    for (var record : records) {
                        try {
                            merge(json.readTree(record.value()));
                        } catch (RuntimeException failure) {
                            log.warn("Invalid replay quote at offset {}: {}", record.offset(), failure.getClass().getSimpleName());
                        }
                    }
                    publishIfDue(records.count());
                }
            } catch (RuntimeException failure) {
                if (!running) return;
                log.warn("Retrying replay quotes after {}", failure.getClass().getSimpleName());
                try { Thread.sleep(1000); } catch (InterruptedException ignored) { return; }
            }
        }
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
