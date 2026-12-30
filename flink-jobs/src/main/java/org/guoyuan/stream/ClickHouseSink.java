package org.guoyuan.stream;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ScheduledFuture;
import org.apache.flink.api.common.operators.ProcessingTimeService;
import org.apache.flink.api.connector.sink2.Sink;
import org.apache.flink.api.connector.sink2.SinkWriter;
import org.apache.flink.api.connector.sink2.WriterInitContext;

/** At-least-once. A checkpoint barrier waits for every insert to be acknowledged. */
final class ClickHouseSink implements Sink<String> {
    private final String table;
    private final boolean compact;

    ClickHouseSink(String table) {
        this(table, false);
    }

    ClickHouseSink(String table, boolean compact) {
        Observation.require(java.util.Set.of("daily", "late", "market_group", "cep_match").contains(table),
                "Unexpected table");
        Observation.require(!compact || "daily".equals(table), "Compact format is only supported for daily");
        this.table = table;
        this.compact = compact;
    }

    @Override
    public SinkWriter<String> createWriter(WriterInitContext context) throws IOException {
        String secret = Files.readString(Path.of("/run/guoyuan/ch_writer")).strip();
        String result = System.getenv("WAREHOUSE_RESULT_FILE");
        URI uri = URI.create("http://clickhouse:8123/?wait_end_of_query=1");
        if (result != null) {
            String batch = Files.readString(Path.of(result)).strip();
            Observation.require(batch.matches("[0-9a-f]{64}"), "Invalid result batch");
            return new Writer(uri, secret, table, batch, 2048, compact, 1);
        }
        if (!"daily".equals(table)) return new Writer(uri, secret, table);
        int batchRows = Integer.parseInt(System.getenv().getOrDefault("REPLAY_DAILY_BATCH_ROWS", "2048"));
        int inFlight = Integer.parseInt(System.getenv().getOrDefault("REPLAY_DAILY_IN_FLIGHT", "1"));
        long interval = Long.parseLong(System.getenv().getOrDefault("REPLAY_DAILY_FLUSH_MS", "0"));
        Observation.require(interval >= 0, "Invalid replay flush interval");
        var writer = new Writer(URI.create(uri + "&async_insert=0"), secret, table, null, batchRows, compact, inFlight);
        if (interval > 0) writer.scheduleFlush(context.getProcessingTimeService(), interval);
        return writer;
    }

    static final class Writer implements SinkWriter<String> {
        private static final int MAX_BATCH_BYTES = 16 * 1024 * 1024;
        private static final int MAX_IN_FLIGHT_BYTES = 32 * 1024 * 1024;
        private static final int MAX_IN_FLIGHT_ROWS = 32768;
        private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        private final URI uri;
        private final String password;
        private final byte[] prefix;
        private final String resultPrefix;
        private final int batchRows;
        private final int maxInFlight;
        private final ByteArrayOutputStream body = new ByteArrayOutputStream();
        // Only the mailbox thread reads or mutates the buffer, requests and acknowledgements.
        private final ArrayList<Batch> pending = new ArrayList<>();
        private int size, pendingRows, pendingBytes;
        private ScheduledFuture<?> flushTimer;

        private static final class Batch {
            private final byte[] bytes;
            private final int rows;
            private CompletableFuture<HttpResponse<String>> response;

            Batch(byte[] bytes, int rows) {
                this.bytes = bytes;
                this.rows = rows;
            }
        }

        Writer(URI uri, String password, String table) {
            this(uri, password, table, null, 2048, false, 1);
        }

        Writer(URI uri, String password, String table, String batch, int batchRows, boolean compact, int maxInFlight) {
            Observation.require(batchRows > 0 && batchRows <= 16384, "Invalid daily batch size");
            Observation.require(maxInFlight >= 1 && maxInFlight <= 4, "Invalid daily in-flight request limit");
            this.uri = uri;
            this.password = password;
            this.batchRows = batchRows;
            this.maxInFlight = maxInFlight;
            String target = batch == null ? "guoyuan." + table : "guoyuan_data.flink_input_" + table;
            String format = compact
                    ? " (" + (batch == null ? "" : "result_batch_id,") + String.join(",", DailyInsert.COLUMNS)
                            + (batch == null && Boolean.parseBoolean(System.getenv("REPLAY_ROUNDS_ENABLED")) ? ",replay_round" : "")
                            + ") FORMAT JSONCompactEachRow\n"
                    : " FORMAT JSONEachRow\n";
            prefix = ("INSERT INTO " + target + format).getBytes(StandardCharsets.UTF_8);
            resultPrefix = batch == null ? "" : compact ? "[\"" + batch + "\"," : "{\"result_batch_id\":\"" + batch + "\",";
            body.writeBytes(prefix);
        }

        void scheduleFlush(ProcessingTimeService time, long interval) {
            flushTimer = time.registerTimer(time.getCurrentProcessingTime() + interval, ignored -> {
                if (size > 0) submit();
                else acknowledgeCompleted();
                scheduleFlush(time, interval);
            });
        }

        @Override
        public void write(String row, Context ctx) throws IOException, InterruptedException {
            byte[] bytes = (resultPrefix.isEmpty() ? row : resultPrefix + row.substring(1)).getBytes(StandardCharsets.UTF_8);
            if (prefix.length + bytes.length + 1 > MAX_BATCH_BYTES) throw new IOException("ClickHouse row exceeds batch byte limit");
            if (body.size() + bytes.length + 1 > MAX_BATCH_BYTES) submit();
            body.writeBytes(bytes);
            body.write('\n');
            if (++size >= batchRows) submit();
        }

        private void submit() throws IOException, InterruptedException {
            acknowledgeCompleted();
            while (pending.size() >= maxInFlight || pendingRows + size > MAX_IN_FLIGHT_ROWS
                    || pendingBytes + body.size() > MAX_IN_FLIGHT_BYTES) {
                acknowledge(0);
                acknowledgeCompleted();
            }
            var batch = new Batch(body.toByteArray(), size);
            pending.add(batch);
            pendingRows += batch.rows;
            pendingBytes += batch.bytes.length;
            size = 0;
            body.reset();
            body.writeBytes(prefix);
            send(batch);
        }

        private void send(Batch batch) {
            var request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(30))
                    .header("X-ClickHouse-User", "stream_writer").header("X-ClickHouse-Key", password)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(batch.bytes)).build();
            batch.response = client.sendAsync(request, HttpResponse.BodyHandlers.ofString());
        }

        private void acknowledgeCompleted() throws IOException, InterruptedException {
            for (int index = 0; index < pending.size();) {
                var response = pending.get(index).response;
                if (response == null || response.isDone()) acknowledge(index);
                else index++;
            }
        }

        private void acknowledge(int index) throws IOException, InterruptedException {
            var batch = pending.get(index);
            // Replaying a failed request uses exactly the same bytes. Flink normally restarts the task.
            if (batch.response == null) send(batch);
            HttpResponse<String> response;
            try {
                response = batch.response.get();
            } catch (ExecutionException failed) {
                batch.response = null;
                throw new IOException("ClickHouse request failed", failed.getCause());
            }
            if (response.statusCode() != 200 || !response.body().isBlank()) {
                batch.response = null;
                throw new IOException("ClickHouse insert failed (HTTP " + response.statusCode()
                        + ", code " + response.headers().firstValue("X-ClickHouse-Exception-Code").orElse("?") + ")");
            }
            pending.remove(index);
            pendingRows -= batch.rows;
            pendingBytes -= batch.bytes.length;
        }

        @Override
        public void flush(boolean endOfInput) throws IOException, InterruptedException {
            if (size > 0) submit();
            while (!pending.isEmpty()) {
                acknowledgeCompleted();
                if (!pending.isEmpty()) acknowledge(0);
            }
        }

        @Override
        public void close() {
            if (flushTimer != null) flushTimer.cancel(false);
            for (var batch : pending) {
                if (batch.response != null) batch.response.cancel(true);
            }
        }
    }
}
