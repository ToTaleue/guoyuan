package org.guoyuan.stream;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Set;
import java.util.HashSet;
import java.util.Map;
import java.util.List;

/** A private copy of the selected records, built from the same bytes that were checksummed. */
final class ReplayFile implements AutoCloseable {
    @FunctionalInterface
    interface Publisher {
        void send(String day, String key, byte[] value) throws Exception;
    }

    final String snapshot;
    private final FileChannel spool;
    private final long records;
    private final Map<String, List<ReplayNews.Event>> news;

    private ReplayFile(String snapshot, FileChannel spool, long records, Map<String, List<ReplayNews.Event>> news) {
        this.snapshot = snapshot;
        this.spool = spool;
        this.records = records;
        this.news = news;
    }

    static ReplayFile prepare(Path path, String from, String until) throws Exception {
        var info = Observation.JSON.readTree(path.resolveSibling("input.json").toFile());
        var indicatorPath = path.resolveSibling("indicators.ndjson");
        var newsPath = path.resolveSibling("news.ndjson");
        boolean hasNews = Files.exists(newsPath);
        Set<String> days = new HashSet<>();
        var spool = FileChannel.open(Files.createTempFile("guoyuan-replay-", ".bin"),
                StandardOpenOption.READ, StandardOpenOption.WRITE, StandardOpenOption.DELETE_ON_CLOSE);
        try (var assets = new Input(path);
                var indicators = Files.exists(indicatorPath) ? new Input(indicatorPath) : null) {
            // Keep the channel open for retries. This buffer is drained before the spool is used.
            var out = new DataOutputStream(new BufferedOutputStream(Channels.newOutputStream(spool), 65536));
            Entry asset = assets.read();
            Entry indicator = indicators == null ? null : indicators.read();
            long count = 0;
            while (asset != null || indicator != null) {
                boolean takeAsset = indicator == null || asset != null && asset.day().compareTo(indicator.day()) <= 0;
                Entry next = takeAsset ? asset : indicator;
                if (next.day().compareTo(from) >= 0 && next.day().compareTo(until) <= 0) {
                    out.writeUTF(next.day());
                    out.writeUTF(next.key());
                    out.writeInt(next.value().length);
                    out.write(next.value());
                    count++;
                    if (hasNews) days.add(next.day());
                }
                if (takeAsset) asset = assets.read();
                else indicator = indicators.read();
            }
            out.flush();
            String assetHash = assets.hash();
            Observation.require(assetHash.equals(info.required("sha256").asText()), "Replay checksum mismatch");
            String snapshot = assetHash;
            if (indicators != null) {
                String indicatorHash = indicators.hash();
                Observation.require(indicatorHash.equals(info.required("indicators_sha256").asText()),
                        "Market indicator checksum mismatch");
                snapshot = Replay.hash(assetHash + ":" + indicatorHash);
            }
            Observation.require(count > 0, "No data in requested range");
            Map<String, List<ReplayNews.Event>> news = Map.of();
            if (hasNews) {
                var newsHash = info.required("news_sha256").asText();
                news = ReplayNews.load(newsPath, newsHash, from, until, days);
                snapshot = Replay.hash(snapshot + ":" + newsHash);
            } else {
                Observation.require(!info.has("news_sha256"), "Missing news.ndjson");
            }
            return new ReplayFile(snapshot, spool, count, news);
        } catch (Exception failure) {
            try {
                spool.close();
            } catch (IOException closeFailure) {
                failure.addSuppressed(closeFailure);
            }
            throw failure;
        }
    }

    List<ReplayNews.Event> news(String day) {
        return news.getOrDefault(day, List.of());
    }

    void publish(String resumeFrom, Publisher publisher) throws Exception {
        spool.position(0);
        var input = new DataInputStream(new BufferedInputStream(Channels.newInputStream(spool), 65536));
        for (long i = 0; i < records; i++) {
            String day = input.readUTF();
            String key = input.readUTF();
            int size = input.readInt();
            if (day.compareTo(resumeFrom) < 0) {
                input.skipNBytes(size);
            } else {
                byte[] value = new byte[size];
                input.readFully(value);
                publisher.send(day, key, value);
            }
        }
    }

    @Override
    public void close() throws IOException {
        spool.close();
    }

    private record Entry(String day, String key, byte[] value) {}

    private static final class Input implements AutoCloseable {
        private final MessageDigest digest = MessageDigest.getInstance("SHA-256");
        private final BufferedReader reader;
        private String lastDay;

        Input(Path path) throws Exception {
            reader = new BufferedReader(new InputStreamReader(new DigestInputStream(Files.newInputStream(path), digest),
                    StandardCharsets.UTF_8.newDecoder()), 65536);
        }

        Entry read() throws Exception {
            String line = reader.readLine();
            if (line == null) return null;
            byte[] value = line.getBytes(StandardCharsets.UTF_8);
            Observation o = Observation.parse(value, 0, 0);
            Observation.require(o.seal == null && !o.simulated, "Unexpected control record in input");
            String day = o.day();
            Observation.require(lastDay == null || day.compareTo(lastDay) >= 0, "Reorder the feed by trade_date");
            lastDay = day;
            return new Entry(day, o.key(), value);
        }

        String hash() {
            return HexFormat.of().formatHex(digest.digest());
        }

        @Override
        public void close() throws IOException {
            reader.close();
        }
    }
}
