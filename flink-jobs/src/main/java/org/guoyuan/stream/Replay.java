package org.guoyuan.stream;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Properties;
import java.util.concurrent.atomic.AtomicReference;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringSerializer;

/** Publish raw observations only. All feature, window and model computations belong to Flink. */
public final class Replay implements AutoCloseable {
    private final KafkaProducer<String, byte[]> producer;
    private final AtomicReference<Exception> error = new AtomicReference<>();
    private final Options options;
    private final ReplayFile prepared;
    private final byte[] snapshot;
    private final String resumeFrom;
    private final long round;
    private boolean inRange;
    private String current;
    private long sent;
    private final long startMs, tailMs, producerSetupMs;
    private final boolean profile = Boolean.parseBoolean(System.getenv("PROFILE_FEATURES"));

    // One producer per project. An interrupted partial day can be replayed: the 1d reduction is idempotent.
    static LocalDate boundary(Observation last) {
        if (last == null) return LocalDate.MIN;
        return last.seal == null ? LocalDate.parse(last.day()) : LocalDate.parse(last.seal).plusDays(1);
    }

    private static ConsumerRecord<byte[], byte[]> tail(String broker) throws Exception {
        var partition = new TopicPartition(DailyJob.TOPIC, 0);
        var settings = Map.<String, Object>of("bootstrap.servers", broker, "enable.auto.commit", false);
        try (var reader = new KafkaConsumer<>(settings, new ByteArrayDeserializer(), new ByteArrayDeserializer())) {
            var feed = List.of(partition);
            reader.assign(feed);
            long end = reader.endOffsets(feed).get(partition);
            if (end == 0) return null;
            reader.seek(partition, end - 1);
            for (var record : reader.poll(Duration.ofSeconds(15))) {
                return record;
            }
            throw new IllegalStateException("Cannot read replay tail safely");
        }
    }

    static long round(org.apache.kafka.common.header.Headers headers) {
        var header = headers.lastHeader("replay_round");
        long round = header == null ? 0 : Long.parseLong(new String(header.value(), StandardCharsets.UTF_8));
        Observation.require(round >= 0, "Invalid replay round");
        return round;
    }

    private static String broker() {
        return System.getenv().getOrDefault("KAFKA_BOOTSTRAP", "kafka:9092");
    }

    static long currentRound() throws Exception {
        var last = tail(broker());
        return last == null ? 0 : round(last.headers());
    }

    static boolean isReset(org.apache.kafka.common.header.Headers headers) {
        return headers.lastHeader("reset") != null;
    }

    private static Observation last(String broker, String snapshot, long round) throws Exception {
        var record = tail(broker);
        if (record == null || isReset(record.headers()) || round(record.headers()) != round) return null;
        var header = record.headers().lastHeader("snapshot");
        Observation.require(header != null && snapshot.equals(new String(header.value(), StandardCharsets.UTF_8)),
                "Different replay content. Select a separate Compose project and port.");
        return Observation.parse(record.value(), record.partition(), record.offset());
    }

    static void reset(long round) throws Exception {
        var settings = Map.<String, Object>of("bootstrap.servers", broker(), "acks", "all", "enable.idempotence", true);
        try (var producer = new KafkaProducer<>(settings, new StringSerializer(), new ByteArraySerializer())) {
            var marker = new ProducerRecord<>(DailyJob.TOPIC, 0, "reset", new byte[0]);
            marker.headers().add("reset", new byte[0]);
            marker.headers().add("replay_round", Long.toString(round).getBytes(StandardCharsets.UTF_8));
            producer.send(marker).get();
        }
    }

    record Options(String mode, String from, String until, long pause) {
        Options {
            Observation.require(mode.equals("demo") || mode.equals("file"), "Use REPLAY_MODE=demo or file");
            Observation.require(pause >= 0 && pause <= 60000 && from.compareTo(until) <= 0, "Invalid replay options");
        }

        static Options environment() {
            return new Options(System.getenv().getOrDefault("REPLAY_MODE", "demo"),
                    LocalDate.parse(System.getenv().getOrDefault("FROM_DAY", "1900-01-01")).toString(),
                    LocalDate.parse(System.getenv().getOrDefault("UNTIL_DAY", "2299-12-31")).toString(),
                    Long.parseLong(System.getenv().getOrDefault("DAY_PAUSE_MS", "0")));
        }

        ReplayFile prepare() throws Exception {
            return mode.equals("file") ? ReplayFile.prepare(Path.of("/replay/observations.ndjson"), from, until) : null;
        }
    }

    private Replay(Options options, ReplayFile prepared, String snapshot, long startMs, long round) throws Exception {
        var settings = new Properties();
        settings.put("bootstrap.servers", System.getenv().getOrDefault("KAFKA_BOOTSTRAP", "kafka:9092"));
        settings.put("acks", "all");
        settings.put("enable.idempotence", "true");
        settings.put("compression.type", "lz4");
        this.options = options;
        this.prepared = prepared;
        this.snapshot = snapshot.getBytes(StandardCharsets.UTF_8);
        this.startMs = startMs;
        this.round = round;
        long timer = System.nanoTime();
        resumeFrom = boundary(last(settings.getProperty("bootstrap.servers"), snapshot, round)).toString();
        tailMs = Duration.ofNanos(System.nanoTime() - timer).toMillis();
        if (options.pause() == 0) {
            settings.put("batch.size", 128 * 1024);
            settings.put("linger.ms", 5);
        }
        timer = System.nanoTime();
        producer = new KafkaProducer<>(settings, new StringSerializer(), new ByteArraySerializer());
        producerSetupMs = Duration.ofNanos(System.nanoTime() - timer).toMillis();
    }

    private void send(String key, byte[] line) throws Exception {
        if (Thread.currentThread().isInterrupted()) throw new InterruptedException();
        if (error.get() != null) throw error.get();
        var message = new ProducerRecord<>(DailyJob.TOPIC, 0, key, line);
        message.headers().add("snapshot", snapshot);
        message.headers().add("replay_round", Long.toString(round).getBytes(StandardCharsets.UTF_8));
        long timer = profile && sent == 0 ? System.nanoTime() : 0;
        producer.send(message, (meta, exception) -> {
            if (exception != null) error.compareAndSet(null, exception);
        });
        if (timer != 0) {
            System.out.printf("replay-startup startMs=%d tailMs=%d producerSetupMs=%d firstSendMs=%d firstSendReturnedMs=%d%n",
                    startMs, tailMs, producerSetupMs, Duration.ofNanos(System.nanoTime() - timer).toMillis(),
                    System.currentTimeMillis());
        }
    }

    private void seal() throws Exception {
        var news = prepared == null ? ReplayNews.demo(current) : prepared.news(current);
        // A sealed market day is the durable resume cursor. Acknowledge its news first;
        // a crash before the seal may repeat news, with the same event_id.
        var pending = new java.util.ArrayList<java.util.concurrent.Future<org.apache.kafka.clients.producer.RecordMetadata>>();
        for (var event : news) {
            byte[] payload = event.value();
            if (round != 0) {
                var newsPayload = (com.fasterxml.jackson.databind.node.ObjectNode) Observation.JSON.readTree(payload);
                newsPayload.put("replay_round", round);
                payload = Observation.JSON.writeValueAsBytes(newsPayload);
            }
            var record = new ProducerRecord<>(ReplayNews.TOPIC, 0, event.id(), payload);
            record.headers().add("snapshot", snapshot);
            record.headers().add("replay_round", Long.toString(round).getBytes(StandardCharsets.UTF_8));
            pending.add(producer.send(record));
        }
        for (var delivery : pending) delivery.get();
        send("seal", ("{\"seal\":\"" + current + "\"}").getBytes(StandardCharsets.UTF_8));
    }

    private void emit(String day, String key, byte[] line) throws Exception {
        if (!day.equals(current)) {
            if (current != null) {
                Observation.require(day.compareTo(current) > 0, "Reorder the feed by trade_date");
                seal();
                if (options.pause() > 0) Thread.sleep(options.pause());
            }
            current = day;
        }
        send(key, line);
        sent++;
    }

    private void emitExample(Observation o) throws Exception {
        String day = o.day();
        if (day.compareTo(options.from()) < 0 || day.compareTo(options.until()) > 0) return;
        inRange = true;
        if (day.compareTo(resumeFrom) >= 0) emit(day, o.key(), Observation.JSON.writeValueAsBytes(o));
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
        boolean probe = "true".equals(System.getenv("CHECK_LATE")) && resumeFrom.equals(LocalDate.MIN.toString());
        for (int i = 0; i < 80; i++) {
            for (int k = 0; k < 4; k++) {
                var o = example(i, k, day);
                if (probe && i == 0 && k == 0) {
                    old = o;
                    emitExample(o); // exact duplicate before the seal
                }
                emitExample(o);
            }
            if (probe && i == 3 && old != null && current != null) send(old.key(), Observation.JSON.writeValueAsBytes(old));
            do day = day.plusDays(1); while (day.getDayOfWeek().getValue() > 5);
        }
    }

    @Override
    public void close() {
        // Drain outstanding sends before the control service writes the next round boundary.
        boolean interrupted = Thread.interrupted();
        try {
            producer.close(Duration.ofSeconds(5));
        } finally {
            if (interrupted) Thread.currentThread().interrupt();
        }
    }

    public static void main(String[] args) throws Exception {
        Options options = Options.environment();
        if (args.length == 1 && args[0].equals("serve")) {
            ReplayControl.serve(options);
        } else {
            try (var prepared = options.prepare()) {
                run(options, prepared, System.currentTimeMillis(), currentRound());
            }
        }
    }

    static void run(Options options, ReplayFile prepared, long startMs, long round) throws Exception {
        String id = prepared == null ? hash("guoyuan.synthetic.v1") : prepared.snapshot;
        try (var input = new Replay(options, prepared, id, startMs, round)) {
            if (prepared == null) {
                input.demo();
                Observation.require(input.inRange, "No data in requested range");
            } else {
                prepared.publish(input.resumeFrom, input::emit);
            }
            if (input.sent == 0) {
                System.out.printf("mode=%s observations=0 already_closed_before=%s%n", options.mode(), input.resumeFrom);
                return;
            }
            input.seal();
            input.producer.flush();
            if (input.error.get() != null) throw input.error.get();
            System.out.printf("mode=%s observations=%d closed_through=%s%n", options.mode(), input.sent, input.current);
        }
    }
}
