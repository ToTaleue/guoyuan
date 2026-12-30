package org.guoyuan.features;

import jakarta.annotation.PreDestroy;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.LocalDate;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

/** One demo dashboard replica. Persistent alert history is served by the alert service. */
@RestController
class AlertBridge {
    private static final Logger log = LoggerFactory.getLogger(AlertBridge.class);
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1)).build();
    private final LinkedHashSet<String> recent = new LinkedHashSet<>();
    private final Updates updates;
    private final ObjectMapper json;
    private Thread reader;
    private volatile boolean running, connected;
    private volatile long received;

    AlertBridge(Updates updates, ObjectMapper json) {
        this.updates = updates;
        this.json = json;
    }

    @GetMapping(value="/api/stream/catalog", produces="application/json")
    ResponseEntity<?> catalog() {
        return readAlertService("/catalog", "catalog unavailable");
    }

    @GetMapping(value="/api/stream/alerts/recent", produces="application/json")
    ResponseEntity<?> recentPublished() {
        if (updates.roundsEnabled()) updates.monitorRound();
        return readAlertService("/alerts/recent" + (updates.roundsEnabled() ? "?round=" + updates.round() : ""), "alert service unavailable");
    }

    private ResponseEntity<?> readAlertService(String path, String error) {
        var req = HttpRequest.newBuilder(URI.create("http://alert-service:8080" + path))
                .timeout(Duration.ofSeconds(4)).GET().build();
        try {
            var response = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 200) return ResponseEntity.ok(json.readTree(response.body()));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception ignored) {
            // Never represent a failed metadata read as an empty registry.
        }
        return ResponseEntity.status(503).body(Map.of("error", error));
    }

    @GetMapping(value="/api/stream/alerts", produces="application/json")
    ResponseEntity<?> alerts(@RequestParam String batch, @RequestParam String asset, @RequestParam String measure,
                             @RequestParam(defaultValue="10") int limit,
                             @RequestParam(defaultValue="2300-01-01") LocalDate before) {
        if (!batch.matches("[0-9a-f]{64}") || !asset.matches("[A-Za-z0-9._-]{1,48}") ||
                !List.of("yield","close").contains(measure) || limit < 1 || limit > 100 ||
                before.getYear() < 1900 || before.isAfter(LocalDate.of(2300,1,1))) {
            return ResponseEntity.badRequest().body(Map.of("error","invalid risk request"));
        }
        var uri = URI.create("http://alert-service:8080/alerts?batch=" + batch + "&asset=" + asset
                + "&measure=" + measure + "&limit=" + limit + "&before=" + before);
        try {
            var req = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(4)).GET().build();
            var response = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 200) {
                var data = json.readTree(response.body());
                return ResponseEntity.ok(Map.of("status", data.required("status"), "history", data.required("history"),
                        "channel",Map.of("connected",connected,"received",received)));
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception ignored) {
            // Do not replace an unavailable ledger with an empty event list.
        }
        return ResponseEntity.status(503).body(Map.of("error", "alert service unavailable"));
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        if (Boolean.parseBoolean(System.getenv("GUOYUAN_PRECOMPUTED_FEATURES"))) return;
        running = true;
        reader = Thread.ofPlatform().name("alert-websocket").start(this::consume);
    }

    void relay(String key, String payload) {
        var event = json.readTree(payload);
        if (key == null || !key.matches("[a-f0-9]{64}") ||
                !key.equals(event.required("event_id").asString()) || !event.path("replay").asBoolean(false)) {
            throw new IllegalArgumentException("Unexpected event");
        }
        if (updates.roundsEnabled() && !updates.acceptRound(event.path("replay_round").asLong(0))) return;
        if (recent.contains(key)) return;
        updates.alert(payload);
        recent.add(key);
        if (recent.size() > 10000) recent.removeFirst();
        received++;
    }

    private void consume() {
        var options = Map.<String, Object>of("bootstrap.servers", "kafka:9092", "group.id", "market-dashboard-v1",
                "enable.auto.commit", false, "auto.offset.reset", "earliest", "max.poll.records", 128);
        while (running) {
            try (var c = new KafkaConsumer<>(options, new StringDeserializer(), new StringDeserializer())) {
                c.subscribe(List.of("alert.triggered"));
                while (running) {
                    var messages = c.poll(Duration.ofMillis(500));
                    for (var m : messages) relay(m.key(),m.value());
                    if (!messages.isEmpty()) c.commitSync(Duration.ofSeconds(10));
                    connected = !c.assignment().isEmpty();
                }
            } catch (Exception ex) {
                connected = false;
                if (!running) return;
                log.warn("Retrying alert channel after {}", ex.getClass().getSimpleName());
                try { Thread.sleep(2000); } catch (InterruptedException ignored) { return; }
            }
        }
    }

    @PreDestroy
    void stop() throws InterruptedException {
        running = false;
        if (reader != null) {
            reader.join(2000);
            if (reader.isAlive()) reader.interrupt();
        }
        http.close();
    }
}
