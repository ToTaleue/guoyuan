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
        return new Writer(URI.create("http://clickhouse:8123/?wait_end_of_query=1"), secret, table);
    }

    static final class Writer implements SinkWriter<String> {
        private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        private final HttpRequest.Builder request;
        private final String prefix;
        private final StringBuilder body = new StringBuilder();
        private int size;

        Writer(URI uri, String password, String table) {
            request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(30))
                    .header("X-ClickHouse-User", "stream_writer")
                    .header("X-ClickHouse-Key", password);
            prefix = "INSERT INTO guoyuan." + table + " FORMAT JSONEachRow\n";
        }

        @Override
        public void write(String row, Context ctx) throws IOException, InterruptedException {
            body.append(row).append('\n');
            if (++size >= 2048) flush(false);
        }

        @Override
        public void flush(boolean endOfInput) throws IOException, InterruptedException {
            if (size == 0) return;
            var post = request.POST(HttpRequest.BodyPublishers.ofString(prefix + body, StandardCharsets.UTF_8));
            var response = client.send(post.build(), HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200 || !response.body().isBlank()) {
                throw new IOException("ClickHouse insert failed (HTTP " + response.statusCode()
                        + ", code " + response.headers().firstValue("X-ClickHouse-Exception-Code").orElse("?") + ")");
            }
            size = 0;
            body.setLength(0);
        }

        @Override
        public void close() {}
    }
}
