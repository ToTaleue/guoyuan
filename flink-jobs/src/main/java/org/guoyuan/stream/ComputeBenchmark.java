package org.guoyuan.stream;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.flink.api.common.JobExecutionResult;
import org.apache.flink.api.common.RuntimeExecutionMode;
import org.apache.flink.api.common.accumulators.LongCounter;
import org.apache.flink.api.common.functions.OpenContext;
import org.apache.flink.api.common.functions.RichFlatMapFunction;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.util.Collector;

/** Run the daily compute graph locally with bounded input and in-memory result accumulators. */
public final class ComputeBenchmark {
    private static final List<String> STREAMS = List.of("daily", "risk", "signals", "quotes", "late");

    private record Measurement(long rawInput, long dailyOutput, Map<String, Object> digests) {}

    private ComputeBenchmark() {}

    public static void main(String[] args) throws Exception {
        Observation.require(args.length == 3, "Usage: ComputeBenchmark <observations.ndjson> <warmups> <runs>");
        Observation.require(Boolean.parseBoolean(System.getenv("REPLAY_LIVE_QUOTES_ENABLED"))
                && !Boolean.parseBoolean(System.getenv("PROFILE_FEATURES")), "Enable live quotes and disable profiling");
        int warmups = Integer.parseInt(args[1]);
        int runs = Integer.parseInt(args[2]);
        Observation.require(warmups >= 0 && runs > 0, "Invalid benchmark run counts");
        Path spool = Files.createTempFile("guoyuan-compute-", ".bin");
        try {
            String snapshot = prepare(Path.of(args[0]), spool);
            Map<String, Object> expected = null;
            for (int parallelism : new int[]{1, 2, 4, 8}) {
                long allStarted = System.nanoTime();
                long measuredStarted = allStarted, inputs = 0, outputs = 0, measuredInputs = 0, measuredOutputs = 0;
                for (int run = 0; run < warmups + runs; run++) {
                    if (run == warmups) measuredStarted = System.nanoTime();
                    var result = run(spool, parallelism, run, run < warmups, snapshot);
                    var digests = result.digests();
                    if (expected == null) expected = digests;
                    else Observation.require(expected.equals(digests), "Business results differ: " + result);
                    inputs += result.rawInput();
                    outputs += result.dailyOutput();
                    if (run >= warmups) {
                        measuredInputs += result.rawInput();
                        measuredOutputs += result.dailyOutput();
                    }
                }
                long stopped = System.nanoTime();
                System.out.println(Observation.JSON.writeValueAsString(Map.of(
                        "parallelism", parallelism, "warmups", warmups, "runs", runs,
                        "allInputPerSecond", rate(inputs, stopped - allStarted),
                        "allDailyPerSecond", rate(outputs, stopped - allStarted),
                        "measuredInputPerSecond", rate(measuredInputs, stopped - measuredStarted),
                        "measuredDailyPerSecond", rate(measuredOutputs, stopped - measuredStarted))));
            }
        } finally {
            Files.deleteIfExists(spool);
        }
    }

    private static long rate(long count, long elapsedNs) {
        return Math.round(count * 1e9 / elapsedNs);
    }

    private static String prepare(Path file, Path spool) throws Exception {
        try (var replay = ReplayFile.prepare(file, "1900-01-01", "2299-12-31");
             var output = new DataOutputStream(new BufferedOutputStream(Files.newOutputStream(spool)))) {
            var previous = new String[1];
            replay.publish("1900-01-01", (day, key, bytes) -> {
                if (previous[0] != null && !day.equals(previous[0])) seal(output, previous[0]);
                frame(output, bytes);
                previous[0] = day;
            });
            seal(output, previous[0]);
            return replay.snapshot;
        }
    }

    private static void seal(DataOutputStream out, String day) throws Exception {
        frame(out, ("{\"seal\":\"" + day + "\"}").getBytes(StandardCharsets.UTF_8));
    }

    private static void frame(DataOutputStream out, byte[] bytes) throws Exception {
        out.writeInt(bytes.length);
        out.write(bytes);
    }

    private static Measurement run(Path spool, int parallelism, int iteration, boolean warmup,
                                   String snapshot) throws Exception {
        var env = StreamExecutionEnvironment.createLocalEnvironment(parallelism);
        env.setParallelism(1);
        env.setRuntimeMode(RuntimeExecutionMode.STREAMING);
        env.setBufferTimeout(100);
        var replay = DailyJob.observations(env.fromSequence(0, 0).setParallelism(1)
                .flatMap(new Decode(spool.toString())).name("Decode finite replay").setParallelism(1)
                .assignTimestampsAndWatermarks(DailyJob.watermarks()).setParallelism(1));
        var closed = DailyJob.closeAssets(replay, parallelism);
        var features = DailyJob.features(closed, parallelism, true);
        digest(features, "daily", parallelism);
        digest(features.getSideOutput(DailyJob.RISK), "risk", parallelism);
        digest(features.getSideOutput(DailyJob.QUOTES), "quotes", parallelism);
        digest(features.getSideOutput(DailyJob.SIGNALS).map(signal -> Observation.JSON.writeValueAsString(signal)), "signals", parallelism);
        digest(closed.getSideOutput(DailyJob.LATE).union(features.getSideOutput(DailyJob.LATE))
                .map(o -> Observation.JSON.writeValueAsString(DailyFeatures.identity(o))), "late", parallelism);
        long start = System.nanoTime();
        var result = env.execute("guoyuan-compute-benchmark");
        long elapsed = System.nanoTime() - start;
        long input = result.<Long>getAccumulatorResult("input");
        long output = count(result, "daily");
        var digests = new LinkedHashMap<String, Object>();
        for (String stream : STREAMS) {
            var sums = ByteBuffer.allocate(32);
            for (int i = 0; i < 4; i++) sums.putLong(result.<Long>getAccumulatorResult(stream + i));
            digests.put(stream, Map.of("count", count(result, stream), "digest", HexFormat.of().formatHex(sums.array())));
        }
        var measurements = Map.of("snapshot", snapshot, "parallelism", parallelism, "iteration", iteration,
                "warmup", warmup, "elapsedMs", elapsed / 1e6, "rawInput", input, "dailyOutput", output,
                "rawInputPerSecond", rate(input, elapsed), "dailyPerSecond", rate(output, elapsed), "digests", digests);
        System.out.println(Observation.JSON.writeValueAsString(measurements));
        return new Measurement(input, output, digests);
    }

    private static long count(JobExecutionResult result, String stream) {
        return result.<Long>getAccumulatorResult(stream + "Count");
    }

    private static void digest(DataStream<String> stream, String name, int parallelism) {
        stream.flatMap(new Digest(name)).name("Digest " + name).setParallelism(parallelism);
    }

    private static final class Decode extends RichFlatMapFunction<Long, Observation> {
        private final String spool;

        Decode(String spool) { this.spool = spool; }

        @Override
        public void flatMap(Long ignored, Collector<Observation> out) throws Exception {
            var count = getRuntimeContext().getLongCounter("input");
            try (var input = new DataInputStream(new BufferedInputStream(Files.newInputStream(Path.of(spool)), 65536))) {
                long offset = 0;
                while (true) {
                    int length;
                    try { length = input.readInt(); }
                    catch (EOFException end) { break; }
                    byte[] bytes = input.readNBytes(length);
                    if (bytes.length != length) throw new EOFException("Truncated benchmark frame");
                    out.collect(Observation.parse(bytes, 0, offset++));
                }
                count.add(offset);
            }
        }
    }

    private static final class Digest extends RichFlatMapFunction<String, String> {
        private final String name;
        private transient MessageDigest sha;
        private transient LongCounter count;
        private transient LongCounter[] sums;

        Digest(String name) { this.name = name; }

        @Override
        public void open(OpenContext context) throws Exception {
            sha = MessageDigest.getInstance("SHA-256");
            count = getRuntimeContext().getLongCounter(name + "Count");
            sums = new LongCounter[4];
            for (int i = 0; i < sums.length; i++) sums[i] = getRuntimeContext().getLongCounter(name + i);
        }

        @Override
        public void flatMap(String value, Collector<String> out) {
            // Add independent digest words modulo 2^64 so task arrival order cannot change the result.
            var words = ByteBuffer.wrap(sha.digest(value.getBytes(StandardCharsets.UTF_8)));
            for (var sum : sums) sum.add(words.getLong());
            count.add(1L);
        }
    }
}
