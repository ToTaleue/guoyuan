package org.guoyuan.features;

import jakarta.annotation.PreDestroy;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.OffsetSpec;
import org.apache.kafka.common.TopicPartition;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Component
class ChainHealth {
    record Broker(boolean reachable, Long end, Long committed) {}
    record Job(String state, long checkpoints, long failed, Long completedAt) {}

    private static final TopicPartition FEED = new TopicPartition("guoyuan.market.replay.v1", 0);
    private final Admin kafka;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1)).build();
    private final ObjectMapper json;
    private final AtomicBoolean checking = new AtomicBoolean();
    volatile Broker broker = new Broker(false, null, null);
    volatile Job job = new Job("UNKNOWN", 0, 0, null);

    ChainHealth(ObjectMapper json) {
        this.json = json;
        if (Boolean.parseBoolean(System.getenv("GUOYUAN_PRECOMPUTED_FEATURES"))) {
            kafka = null;
            job = new Job("DISABLED", 0, 0, null);
        } else {
            kafka = Admin.create(Map.of("bootstrap.servers", "kafka:9092",
                    "request.timeout.ms", 1500, "default.api.timeout.ms", 2000));
        }
    }

    private JsonNode get(String path) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://jobmanager:8081/jobs/" + path))
                .timeout(Duration.ofSeconds(2)).GET().build();
        var response = client.send(request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) throw new IllegalStateException("Flink unavailable");
        return json.readTree(response.body());
    }

    @Scheduled(fixedRate = 5000)
    void check() {
        if (kafka == null || !checking.compareAndSet(false, true)) return;
        try {
            try {
                long end = kafka.listOffsets(Map.of(FEED, OffsetSpec.latest()))
                        .partitionResult(FEED).get(2, TimeUnit.SECONDS).offset();
                var offsets = kafka.listConsumerGroupOffsets("guoyuan-daily-v1")
                        .partitionsToOffsetAndMetadata().get(2, TimeUnit.SECONDS);
                broker = new Broker(true, end, offsets.get(FEED) == null ? null : offsets.get(FEED).offset());
            } catch (Exception e) {
                broker = new Broker(false, null, null);
            }
            try {
                var jobs = get("overview").path("jobs");
                Job current = new Job("WAITING", 0, 0, null);
                for (var item : jobs) {
                    if (!"guoyuan-daily-v1".equals(item.path("name").asString())) continue;
                    var checkpoints = get(item.path("jid").asString() + "/checkpoints");
                    var last = checkpoints.path("latest").path("completed").path("latest_ack_timestamp");
                    current = new Job(item.path("state").asString(), checkpoints.path("counts").path("completed").asLong(),
                            checkpoints.path("counts").path("failed").asLong(), last.isNumber() ? last.asLong() : null);
                    if ("RUNNING".equals(current.state())) break;
                }
                job = current;
            } catch (Exception e) {
                job = new Job("UNAVAILABLE", 0, 0, null);
            }
        } finally {
            checking.set(false);
        }
    }

    @PreDestroy
    void stop() {
        if (kafka != null) kafka.close(Duration.ofSeconds(2));
        client.close();
    }
}
