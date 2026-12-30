package org.guoyuan.stream;

import java.util.List;
import java.util.Map;
import org.apache.flink.api.common.typeinfo.Types;
import org.apache.flink.cep.CEP;
import org.apache.flink.cep.pattern.Pattern;
import org.apache.flink.cep.pattern.conditions.SimpleCondition;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.datastream.SingleOutputStreamOperator;

/** Reconstruct the composite event from primitive observations, independent of the keyed match result. */
final class RegimeCep {
    private RegimeCep() {}

    public static final class Signal {
        public String batch, code, measure, day, eventId, ruleId;
        public boolean valid, shock, transition;
        public long replayRound;
        public double score;

        public Signal() {}

        static Signal from(Map<String, Object> row, PatternState.Rules rules) {
            Signal s = new Signal();
            s.batch = (String) row.get("batch_id");
            s.replayRound = ((Number) row.getOrDefault("replay_round", 0L)).longValue();
            s.code = (String) row.get("wind_code");
            s.measure = (String) row.get("measure");
            s.day = (String) row.get("trade_date");
            s.eventId = (String) row.get("event_id");
            s.ruleId = rules.id();
            s.valid = row.get("state_name") != null && "ok".equals(row.get("window_status"));
            s.transition = s.valid && row.get("previous_state_name") != null;
            if (s.valid && row.get("anomaly_z_20") instanceof Number number) {
                s.score = number.doubleValue();
                s.shock = Math.abs(s.score) >= rules.z();
            }
            return s;
        }

        String key() { return (replayRound == 0 ? "" : replayRound + "/") + batch + "/" + code + "/" + measure; }
    }

    // Strict adjacency counts actual observations. A holiday contributes no element, an invalid day breaks the run.
    static Pattern<Signal, Signal> pattern(int horizon) {
        Observation.require(horizon >= 1 && horizon <= 60, "Invalid CEP horizon");
        var rule = Pattern.<Signal>begin("shock").where(new SimpleCondition<Signal>() {
            @Override public boolean filter(Signal s) { return s.valid && s.shock; }
        });
        if (horizon > 1) {
            var quiet = rule.next("quiet").where(new SimpleCondition<Signal>() {
                @Override public boolean filter(Signal s) { return s.valid && !s.shock && !s.transition; }
            });
            rule = horizon == 2 ? quiet.optional() : quiet.times(1, horizon - 1).consecutive().optional();
        }
        return rule.next("switch").where(new SimpleCondition<Signal>() {
            @Override public boolean filter(Signal s) { return s.valid && s.transition; }
        });
    }

    static String encode(Map<String, List<Signal>> match) throws Exception {
        var first = match.get("shock").get(0);
        var last = match.get("switch").get(0);
        Observation.require(first.key().equals(last.key()) && first.ruleId.equals(last.ruleId)
                && first.day.compareTo(last.day) < 0 && last.eventId != null, "Invalid CEP identity");
        var row = new java.util.LinkedHashMap<String, Object>(Map.of(
                "batch_id", last.batch, "wind_code", last.code, "measure", last.measure,
                "trade_date", last.day, "event_id", last.eventId, "event_rule_id", last.ruleId,
                "shock_date", first.day, "shock_z", first.score, "gap", 1 + match.getOrDefault("quiet", List.of()).size()));
        if (last.replayRound != 0) row.put("replay_round", last.replayRound);
        return Observation.JSON.writeValueAsString(row);
    }

    static SingleOutputStreamOperator<String> matches(DataStream<Signal> signals, int horizon) {
        return CEP.pattern(signals.keyBy(Signal::key), pattern(horizon))
                .inEventTime().select(RegimeCep::encode, Types.STRING)
                .name("Shock followed by confirmed regime switch").uid("regime-cep-v1").setParallelism(1);
    }
}
