package org.guoyuan.stream;

import java.io.IOException;
import java.time.Duration;
import java.nio.charset.StandardCharsets;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.flink.api.common.eventtime.Watermark;
import org.apache.flink.api.common.eventtime.WatermarkGenerator;
import org.apache.flink.api.common.eventtime.WatermarkOutput;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.api.common.serialization.SimpleStringSchema;
import org.apache.flink.connector.base.DeliveryGuarantee;
import org.apache.flink.connector.kafka.sink.KafkaRecordSerializationSchema;
import org.apache.flink.connector.kafka.sink.KafkaSink;
import org.apache.flink.connector.kafka.source.KafkaSource;
import org.apache.flink.connector.kafka.source.enumerator.initializer.OffsetsInitializer;
import org.apache.flink.connector.kafka.source.reader.deserializer.KafkaRecordDeserializationSchema;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.datastream.SingleOutputStreamOperator;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.windowing.assigners.TumblingEventTimeWindows;
import org.apache.flink.util.Collector;
import org.apache.flink.util.OutputTag;
import org.apache.kafka.clients.consumer.ConsumerRecord;

public final class DailyJob {
    static final String TOPIC = "guoyuan.market.replay.v1";
    static final String QUOTES_TOPIC = "guoyuan.replay.quotes.v1";
    static final OutputTag<String> QUOTES = new OutputTag<>("workbench-quotes", TypeInformation.of(String.class));
    static final OutputTag<String> RISK = new OutputTag<>("risk-factors", TypeInformation.of(String.class));
    static final OutputTag<RegimeCep.Signal> SIGNALS =
            new OutputTag<>("regime-primitives", TypeInformation.of(RegimeCep.Signal.class));
    static final OutputTag<Observation> LATE = new OutputTag<>("after-close", TypeInformation.of(Observation.class));

    static class Decoder implements KafkaRecordDeserializationSchema<Observation> {
        @Override
        public void deserialize(ConsumerRecord<byte[], byte[]> rec, Collector<Observation> out) throws IOException {
            try {
                if (Replay.isReset(rec.headers())) return;
                var value = Observation.parse(rec.value(), rec.partition(), rec.offset());
                value.producerMillis = rec.timestamp();
                value.replayRound = Replay.round(rec.headers());
                out.collect(value);
            } catch (Exception e) {
                throw new IOException("Invalid replay record at " + rec.partition() + "/" + rec.offset(), e);
            }
        }

        @Override
        public TypeInformation<Observation> getProducedType() {
            return TypeInformation.of(Observation.class);
        }
    }

    /** A single ordered source sends a seal only after every asset for the day has been sent. */
    static class Seals implements WatermarkGenerator<Observation> {
        @Override
        public void onEvent(Observation o, long timestamp, WatermarkOutput out) {
            if (o.seal != null) out.emitWatermark(new Watermark(timestamp + Observation.DAY - 1));
        }

        @Override
        public void onPeriodicEmit(WatermarkOutput out) {}
    }

    static WatermarkStrategy<Observation> watermarks() {
        return WatermarkStrategy.<Observation>forGenerator(ctx -> new Seals())
                .withTimestampAssigner((o, ignored) -> o.eventTimestamp());
    }

    static SingleOutputStreamOperator<Observation> observations(DataStream<Observation> replay) {
        return replay.filter(o -> o.seal == null).uid("replay-observations-v1").setParallelism(1);
    }

    static SingleOutputStreamOperator<Observation> closeAssets(DataStream<Observation> replay, int parallelism) {
        return replay.filter(Observation::isAsset).uid("asset-observations-v1").setParallelism(1)
                .keyBy(Observation::roundKey)
                .window(TumblingEventTimeWindows.of(Duration.ofDays(1)))
                .sideOutputLateData(LATE)
                .reduce(Observation::resolve).name("1d event time").uid("daily-close-v1").setParallelism(parallelism);
    }

    static SingleOutputStreamOperator<String> features(DataStream<Observation> closed, int parallelism,
                                                       boolean compactDaily) {
        return closed.keyBy(Observation::roundKey).process(new Rolling(compactDaily))
                .name("20 changes + frozen model").uid("features-v1").setParallelism(parallelism);
    }

    private static KafkaRecordSerializationSchema<String> outputRecords(String topic) {
        if (Boolean.parseBoolean(System.getenv("REPLAY_ROUNDS_ENABLED"))) {
            // Round-shifted timestamps only order Flink windows. Kafka uses publication time.
            return (value, context, timestamp) -> new ProducerRecord<>(topic, value.getBytes(StandardCharsets.UTF_8));
        }
        return KafkaRecordSerializationSchema.builder().setTopic(topic)
                .setValueSerializationSchema(new SimpleStringSchema()).build();
    }

    public static void main(String[] args) throws Exception {
        var env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.setParallelism(1);
        String bufferTimeout = System.getenv("REPLAY_BUFFER_TIMEOUT_MS");
        if (bufferTimeout != null) {
            env.setBufferTimeout(Long.parseLong(bufferTimeout));
        }
        env.enableCheckpointing(5000);
        int computeParallelism = Integer.parseInt(System.getenv().getOrDefault("REPLAY_COMPUTE_PARALLELISM", "1"));
        Observation.require(computeParallelism >= 1 && computeParallelism <= 8, "Invalid replay compute parallelism");
        String brokers = System.getenv().getOrDefault("KAFKA_BOOTSTRAP", "kafka:9092");
        var source = KafkaSource.<Observation>builder()
                .setBootstrapServers(brokers)
                .setGroupId("guoyuan-daily-v1")
                .setTopics(TOPIC)
                .setStartingOffsets(OffsetsInitializer.earliest())
                .setDeserializer(new Decoder())
                .build();
        var replay = observations(env.fromSource(source, watermarks(), "market-replay")
                .uid("market-replay-v1").setParallelism(1));
        var closed = closeAssets(replay, computeParallelism);
        var indicators = replay.filter(Observation::isMarketIndicator).uid("market-indicators-v1").setParallelism(1)
                .keyBy(Observation::roundKey)
                .window(TumblingEventTimeWindows.of(Duration.ofDays(1)))
                .sideOutputLateData(LATE)
                .reduce(Observation::resolve).name("market indicator 1d").uid("indicator-close-v1").setParallelism(1);
        boolean compactDaily = Boolean.parseBoolean(System.getenv().getOrDefault("REPLAY_DAILY_COMPACT", "true"));
        var features = features(closed, computeParallelism, compactDaily);
        var daily = features.sinkTo(new ClickHouseSink("daily", compactDaily)).name("DWS daily").uid("write-daily-v1")
                .setParallelism(computeParallelism);
        if (Boolean.parseBoolean(System.getenv("REPLAY_DAILY_DISABLE_CHAINING"))) daily.disableChaining();
        var rules = PatternState.Rules.from(System.getenv());
        RegimeCep.matches(features.getSideOutput(SIGNALS), rules.horizon())
                .sinkTo(new ClickHouseSink("cep_match")).name("CEP evidence").uid("write-cep-v1").setParallelism(1);
        closed.union(indicators).filter(MarketGroups::accepts).uid("market-group-input-v1").setParallelism(1)
                .keyBy(o -> o.replayRound == 0 ? "market-groups" : Long.toString(o.replayRound))
                .window(TumblingEventTimeWindows.of(Duration.ofDays(1)))
                .process(new MarketGroups()).name("Cross-asset 1d").uid("market-groups-v1").setParallelism(1)
                .sinkTo(new ClickHouseSink("market_group")).name("DWS groups").uid("write-groups-v1").setParallelism(1);
        closed.getSideOutput(LATE).union(indicators.getSideOutput(LATE)).union(features.getSideOutput(LATE))
                .map(o -> Observation.JSON.writeValueAsString(DailyFeatures.identity(o))).uid("late-row-v1").setParallelism(1)
                .sinkTo(new ClickHouseSink("late")).name("Late event audit").uid("write-late-v1").setParallelism(1);
        var riskSink = KafkaSink.<String>builder().setBootstrapServers(brokers)
                .setDeliveryGuarantee(DeliveryGuarantee.AT_LEAST_ONCE)
                .setRecordSerializer(outputRecords(RiskFactors.TOPIC)).build();
        features.getSideOutput(RISK).sinkTo(riskSink).name("Risk inputs").uid("risk-kafka-v1").setParallelism(1);
        if (Boolean.parseBoolean(System.getenv("REPLAY_LIVE_QUOTES_ENABLED"))) {
            var quotesSink = KafkaSink.<String>builder().setBootstrapServers(brokers)
                    .setDeliveryGuarantee(DeliveryGuarantee.AT_LEAST_ONCE)
                    .setProperty("acks", "all").setProperty("enable.idempotence", "true")
                    .setProperty("linger.ms", "5").setProperty("batch.size", "131072")
                    .setProperty("compression.type", "lz4")
                    .setRecordSerializer(outputRecords(QUOTES_TOPIC)).build();
            features.getSideOutput(QUOTES).sinkTo(quotesSink).name("Workbench quotes")
                    .uid("workbench-quotes-kafka-v1").setParallelism(1).disableChaining();
        }
        env.execute("guoyuan-daily-v1");
    }
}
