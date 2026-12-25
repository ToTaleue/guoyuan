package org.guoyuan.alerts;

import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
class StreamWorker {
    static final String TOPIC = "guoyuan.risk.features.v1";
    static final String ALERTS = "alert.triggered";
    private static final Logger log = LoggerFactory.getLogger(StreamWorker.class);
    private final String brokers = System.getenv().getOrDefault("KAFKA_BOOTSTRAP", "kafka:9092");
    final boolean publish = Boolean.parseBoolean(System.getenv().getOrDefault("ALERT_PUBLISH","true"));
    volatile boolean consuming, sending;
    private volatile boolean running;
    private Thread input, output;
    private final Ledger ledger;
    private final Policy rule;
    private final ObjectMapper json;

    StreamWorker(Ledger ledger, Policy rule, ObjectMapper json) {
        this.ledger = ledger;
        this.rule = rule;
        this.json = json;
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        if (rule.disabled() != null) {
            log.info("Volatility alerts paused: {}", rule.disabled());
            return;
        }
        ledger.register();
        if (Boolean.parseBoolean(System.getenv("GUOYUAN_PRECOMPUTED_FEATURES"))) return;
        running = true;
        input = Thread.ofPlatform().name("risk-features").start(this::consume);
        if (publish) output = Thread.ofPlatform().name("alert-outbox").start(this::dispatch);
    }

    private void consume() {
        var options = Map.<String, Object>of("bootstrap.servers", brokers, "group.id", "risk-" + rule.version(),
                "enable.auto.commit", false, "auto.offset.reset", "earliest", "max.poll.records", 512);
        while (running) {
            try (var consumer = new KafkaConsumer<>(options, new StringDeserializer(), new StringDeserializer())) {
                consumer.subscribe(List.of(TOPIC));
                while (running) {
                    var records = consumer.poll(Duration.ofMillis(500));
                    if (!records.isEmpty()) {
                        var batch = new ArrayList<Decision>(records.count());
                        for (var record : records) batch.add(Decision.evaluate(record.value(), rule, json));
                        ledger.save(batch);
                        consumer.commitSync(Duration.ofSeconds(10));
                    }
                    consuming = !consumer.assignment().isEmpty();
                }
            } catch (Exception failure) {
                consuming = false;
                // Re-open at the last committed offset. Never skip the remainder of a failed poll.
                retry("risk consumer", failure);
            }
        }
    }

    private void dispatch() {
        var opts = Map.<String,Object>of("bootstrap.servers", brokers, "acks", "all", "enable.idempotence", true,
                "max.block.ms", 5000, "request.timeout.ms", 5000, "delivery.timeout.ms", 12000);
        while (running) {
            try (var producer = new KafkaProducer<>(opts, new StringSerializer(), new StringSerializer())) {
                while (running) {
                    var pending = ledger.pending();
                    if (pending.isEmpty()) {
                        sending = true;
                        Thread.sleep(500);
                        continue;
                    }
                    var sends = pending.stream().map(p -> producer.send(
                            new ProducerRecord<>(ALERTS, p.eventId(), p.payload()))).toList();
                    for (var result : sends) result.get(15, TimeUnit.SECONDS);
                    // A crash here permits Kafka redelivery. The event ID is stable across all attempts.
                    ledger.delivered(pending);
                    sending = true;
                }
            } catch (Exception failure) {
                sending = false;
                retry("alert publisher", failure);
            }
        }
    }

    private void retry(String stage, Exception failure) {
        if (!running) return;
        Throwable cause = failure;
        while (cause.getCause() != null && cause != cause.getCause()) cause = cause.getCause();
        log.warn("{} interrupted by {}. Retrying from durable state.", stage, cause.getClass().getSimpleName());
        try { Thread.sleep(2500); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
    }

    @PreDestroy
    void stop() throws InterruptedException {
        running = false;
        for (Thread t : new Thread[]{input, output}) {
            if (t != null) {
                t.join(2000);
                if (t.isAlive()) t.interrupt();
            }
        }
    }
}
