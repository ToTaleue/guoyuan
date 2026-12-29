package org.guoyuan.stream;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ScheduledFuture;
import org.apache.flink.api.common.operators.ProcessingTimeService;
import org.apache.flink.api.connector.sink2.Sink;
import org.apache.flink.api.connector.sink2.SinkWriter;
import org.apache.flink.api.connector.sink2.WriterInitContext;

/** At-least-once. Flush before each barrier. Only FINAL logical rows are visible to consumers. */
final class ClickHouseSink implements Sink<String> {
    private final String table;

    ClickHouseSink(String table) {
        Observation.require(java.util.Set.of("daily", "late", "market_group", "cep_match").contains(table), "Unexpected table");
        this.table = table;
    }

    @Override
    public SinkWriter<String> createWriter(WriterInitContext context) throws IOException {
        String secret = Files.readString(Path.of("/run/guoyuan/ch_writer")).strip();
        String result = System.getenv("WAREHOUSE_RESULT_FILE");
        URI uri = URI.create("http://clickhouse:8123/?wait_end_of_query=1");
        if (result == null) {
            if ("daily".equals(table)) {
                int batchRows = Integer.parseInt(System.getenv().getOrDefault("REPLAY_DAILY_BATCH_ROWS", "2048"));
                // The writer already batches rows and waits for acknowledgements at checkpoints.
                var writer = new Writer(URI.create(uri + "&async_insert=0"), secret, table, null, batchRows);
                long interval = Long.parseLong(System.getenv().getOrDefault("REPLAY_DAILY_FLUSH_MS", "0"));
                Observation.require(interval >= 0, "Invalid replay flush interval");
                if (interval > 0) writer.scheduleFlush(context.getProcessingTimeService(), interval);
                return writer;
            }
            return new Writer(uri, secret, table);
        }
        String batch = Files.readString(Path.of(result)).strip();
        Observation.require(batch.matches("[0-9a-f]{64}"), "Invalid result batch");
        return new Writer(uri, secret, table, batch);
    }

    static final class Writer implements SinkWriter<String> {
        private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        private final HttpRequest.Builder request;
        private final String prefix;
        private final String resultBatch;
        private final int batchRows;
        private final StringBuilder body = new StringBuilder();
        private int size;
        // One submitted batch and one filling batch. The task thread owns all state.
        private byte[] submitted;
        private CompletableFuture<HttpResponse<String>> pending;
        private ScheduledFuture<?> flushTimer;

        Writer(URI uri, String password, String table) {
            this(uri, password, table, null);
        }

        Writer(URI uri, String password, String table, String batch) {
            this(uri, password, table, batch, 2048);
        }

        Writer(URI uri, String password, String table, String batch, int batchRows) {
            Observation.require(batchRows > 0 && batchRows <= 16384, "Invalid daily batch size");
            this.batchRows = batchRows;
            request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(30))
                    .header("X-ClickHouse-User", "stream_writer")
                    .header("X-ClickHouse-Key", password);
            prefix = "INSERT INTO " + (batch != null ? "guoyuan_data.flink_input_" : "guoyuan.")
                    + table + " FORMAT JSONEachRow\n";
            resultBatch = batch == null ? "" : "\"result_batch_id\":\"" + batch + "\",";
        }

        void scheduleFlush(ProcessingTimeService time, long interval) {
            // Flink runs the callback on the operator mailbox, serially with write and checkpoint flush.
            flushTimer = time.registerTimer(time.getCurrentProcessingTime() + interval, ignored -> {
                if (size > 0) {
                    acknowledge();
                    submit();
                } else if (pending != null && pending.isDone()) {
                    acknowledge();
                }
                scheduleFlush(time, interval);
            });
        }

        @Override
        public void write(String row, Context ctx) throws IOException, InterruptedException {
            body.append('{').append(resultBatch).append(row, 1, row.length()).append('\n');
            if (++size >= batchRows) {
                acknowledge();
                submit();
            }
        }

        private void submit() {
            submitted = (prefix + body).getBytes(StandardCharsets.UTF_8);
            size = 0;
            body.setLength(0);
            send();
        }

        private void send() {
            var post = request.POST(HttpRequest.BodyPublishers.ofByteArray(submitted)).build();
            pending = client.sendAsync(post, HttpResponse.BodyHandlers.ofString());
        }

        private void acknowledge() throws IOException, InterruptedException {
            if (submitted == null) return;
            // Keep failed bytes intact until explicit retry or task recovery. Never overtake a failed batch.
            if (pending == null) send();
            HttpResponse<String> response;
            try {
                response = pending.get();
            } catch (ExecutionException failed) {
                pending = null;
                throw new IOException("ClickHouse request failed", failed.getCause());
            }
            pending = null;
            if (response.statusCode() != 200 || !response.body().isBlank()) {
                throw new IOException("ClickHouse insert failed (HTTP " + response.statusCode()
                        + ", code " + response.headers().firstValue("X-ClickHouse-Exception-Code").orElse("?") + ")");
            }
            submitted = null;
        }

        @Override
        public void flush(boolean endOfInput) throws IOException, InterruptedException {
            acknowledge();
            if (size > 0) {
                submit();
                acknowledge();
            }
        }

        @Override
        public void close() {
            if (flushTimer != null) flushTimer.cancel(false);
            if (pending != null) pending.cancel(true);
        }
    }
}
