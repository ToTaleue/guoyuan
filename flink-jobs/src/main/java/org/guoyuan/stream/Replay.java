package org.guoyuan.stream;

import java.io.BufferedReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Properties;
import java.util.concurrent.atomic.AtomicReference;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.StringSerializer;

/** Publish raw observations only. All feature, window and model computations belong to Flink. */
public final class Replay implements AutoCloseable {
    private final KafkaProducer<String, String> producer;
    private final AtomicReference<Exception> error = new AtomicReference<>();
    private final String from, until;
    private final long pause;
    private final String snapshot;
    private final LocalDate resumeFrom;
    private boolean inRange;
    private String current;
    private long sent;

    // One producer per project. An interrupted partial day can be replayed: the 1d reduction is idempotent.
    static LocalDate boundary(Observation last) {
        if (last == null) return LocalDate.MIN;
        return last.seal == null ? LocalDate.parse(last.day()) : LocalDate.parse(last.seal).plusDays(1);
    }

    private static Observation last(String broker, String snapshot) throws Exception {
        var partition = new TopicPartition(DailyJob.TOPIC, 0);
        var settings = Map.<String, Object>of("bootstrap.servers", broker, "enable.auto.commit", false);
        try (var reader = new KafkaConsumer<>(settings, new ByteArrayDeserializer(), new ByteArrayDeserializer())) {
            var feed = List.of(partition);
            reader.assign(feed);
            long end = reader.endOffsets(feed).get(partition);
            if (end == 0) return null;
            reader.seek(partition, end - 1);
            for (var record : reader.poll(Duration.ofSeconds(15))) {
                var header = record.headers().lastHeader("snapshot");
                Observation.require(header != null && snapshot.equals(new String(header.value(), StandardCharsets.UTF_8)),
                        "Different replay content. Select a separate Compose project and port.");
                return Observation.parse(record.value(), record.partition(), record.offset());
            }
            throw new IllegalStateException("Cannot read replay tail safely");
        }
    }

    private Replay(String snapshot) throws Exception {
        var settings = new Properties();
        settings.put("bootstrap.servers", System.getenv().getOrDefault("KAFKA_BOOTSTRAP", "kafka:9092"));
        settings.put("acks", "all");
        settings.put("enable.idempotence", "true");
        settings.put("compression.type", "lz4");
        this.snapshot = snapshot;
        resumeFrom = boundary(last(settings.getProperty("bootstrap.servers"), snapshot));
        from = LocalDate.parse(System.getenv().getOrDefault("FROM_DAY", "1900-01-01")).toString();
        until = LocalDate.parse(System.getenv().getOrDefault("UNTIL_DAY", "2299-12-31")).toString();
        pause = Long.parseLong(System.getenv().getOrDefault("DAY_PAUSE_MS", "0"));
        Observation.require(pause >= 0 && pause <= 60000 && from.compareTo(until) <= 0, "Invalid replay options");
        producer = new KafkaProducer<>(settings, new StringSerializer(), new StringSerializer());
    }

    private void send(String key, String line) throws Exception {
        if (error.get() != null) throw error.get();
        var message = new ProducerRecord<>(DailyJob.TOPIC, 0, key, line);
        message.headers().add("snapshot", snapshot.getBytes(StandardCharsets.UTF_8));
        producer.send(message, (meta, exception) -> {
            if (exception != null) error.compareAndSet(null, exception);
        });
    }

    private void seal() throws Exception {
        if (current == null) return;
        send("seal", "{\"seal\":\"" + current + "\"}");
        if (pause > 0) Thread.sleep(pause);
    }

    private void emit(Observation o, String line) throws Exception {
        String day = o.day();
        if (day.compareTo(from) < 0 || day.compareTo(until) > 0) return;
        inRange = true;
        if (LocalDate.parse(day).isBefore(resumeFrom)) return;
        if (!day.equals(current)) {
            Observation.require(current == null || day.compareTo(current) > 0, "Reorder the feed by trade_date");
            seal();
            current = day;
        }
        send(o.key(), line);
        sent++;
    }

    private record Entry(Observation observation, String line) {}

    private static Entry read(BufferedReader reader) throws Exception {
        String line = reader.readLine();
        if (line == null) return null;
        Observation observation = Observation.parse(line.getBytes(StandardCharsets.UTF_8), 0, 0);
        Observation.require(observation.seal == null && !observation.simulated, "Unexpected control record in input");
        return new Entry(observation, line);
    }

    private void file(Path observations, Path indicators) throws Exception {
        try (BufferedReader assets = Files.newBufferedReader(observations);
                BufferedReader marketIndicators = Files.exists(indicators) ? Files.newBufferedReader(indicators) : null) {
            Entry asset = read(assets);
            Entry indicator = marketIndicators == null ? null : read(marketIndicators);
            while (asset != null || indicator != null) {
                boolean takeAsset = indicator == null
                        || (asset != null && asset.observation().day().compareTo(indicator.observation().day()) <= 0);
                Entry next = takeAsset ? asset : indicator;
                if (takeAsset) asset = read(assets);
                else indicator = read(marketIndicators);
                emit(next.observation(), next.line());
            }
        }
    }

    static String hash(String value) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
    }

    static Observation example(int i, int k, LocalDate day) throws Exception {
        String[] names = {"宽基指数", "成长指数", "商品指数", "十年期收益率"};
        Observation o = new Observation();
        o.wind_code = "EXAMPLE." + (k + 1);
        o.display_name = names[k];
        o.measure = k == 3 ? "yield" : "close";
        o.unit = k == 3 ? "percent" : "index_points";
        o.trade_date = day.toString();
        double trend = Math.sin(i / 9.0 + k * 2) + Math.sin(i / 2.7 + k) * .29 + Math.sin(i * 2.13 + k) * .14;
        o.value = String.format(Locale.ROOT, "%.6f", k == 3 ? 2.1 + trend * .08 :
                (3000 + k * 700) * (1 + .00035 * i + .045 * trend));
        o.batch_id = hash("guoyuan.synthetic.v1");
        o.source_file_id = hash("guoyuan.synthetic.v1." + k);
        o.source_line = 2 + i;
        o.simulated = true;
        return o;
    }

    private void demo() throws Exception {
        var day = LocalDate.of(2026, 1, 5);
        Observation old = null;
        boolean probe = "true".equals(System.getenv("CHECK_LATE")) && resumeFrom.equals(LocalDate.MIN);
        for (int i = 0; i < 80; i++) {
            for (int k = 0; k < 4; k++) {
                var o = example(i, k, day);
                if (probe && i == 0 && k == 0) {
                    old = o;
                    emit(o, Observation.JSON.writeValueAsString(o)); // exact duplicate before the seal
                }
                emit(o, Observation.JSON.writeValueAsString(o));
            }
            if (probe && i == 3 && current != null) send(old.key(), Observation.JSON.writeValueAsString(old));
            do day = day.plusDays(1); while (day.getDayOfWeek().getValue() > 5);
        }
    }

    @Override
    public void close() {
        producer.close();
    }

    static String fileHash(Path path) throws Exception {
        var digest = MessageDigest.getInstance("SHA-256");
        try (var in = Files.newInputStream(path)) {
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) >= 0; ) digest.update(buffer, 0, n);
        }
        return HexFormat.of().formatHex(digest.digest());
    }

    static String fingerprint(Path path) throws Exception {
        var info = Observation.JSON.readTree(path.resolveSibling("input.json").toFile());
        String assetHash = fileHash(path);
        Observation.require(assetHash.equals(info.required("sha256").asText()), "Replay checksum mismatch");
        Path indicators = path.resolveSibling("indicators.ndjson");
        if (!Files.exists(indicators)) return assetHash;
        String indicatorHash = fileHash(indicators);
        Observation.require(indicatorHash.equals(info.required("indicators_sha256").asText()),
                "Market indicator checksum mismatch");
        return hash(assetHash + ":" + indicatorHash);
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 1 && args[0].equals("serve")) {
            ReplayControl.serve();
        } else {
            run();
        }
    }

    static void run() throws Exception {
        String mode = System.getenv().getOrDefault("REPLAY_MODE", "demo");
        Path path = Path.of("/replay/observations.ndjson");
        String id = mode.equals("file") ? fingerprint(path) : hash("guoyuan.synthetic.v1");
        try (var input = new Replay(id)) {
            switch (mode) {
                case "demo" -> input.demo();
                case "file" -> input.file(path, path.resolveSibling("indicators.ndjson"));
                default -> throw new IllegalArgumentException("Use REPLAY_MODE=demo or file");
            }
            Observation.require(input.inRange, "No data in requested range");
            if (input.sent == 0) {
                System.out.printf("mode=%s observations=0 already_closed_before=%s%n", mode, input.resumeFrom);
                return;
            }
            input.seal();
            input.producer.flush();
            if (input.error.get() != null) throw input.error.get();
            System.out.printf("mode=%s observations=%d closed_through=%s%n", mode, input.sent, input.current);
        }
    }
}
