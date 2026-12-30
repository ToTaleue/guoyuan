package org.guoyuan.alerts;

import java.time.LocalDate;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.guoyuan.alerts.Policy.*;

/** Pure rule evaluation. Identical features, version and profile always yield the same event ID. */
record Decision(String batch, String code, String measure, LocalDate day, String model, String inputHash,
                double volatility95, String trainEnd, String eventId, String payload, long replayRound) {
    private static final Set<String> MEASURES = Set.of("close", "yield");
    private static final String SHA = "[a-f0-9]{64}";

    static Decision evaluate(String line, Policy rule, ObjectMapper json) {
        JsonNode input = json.readTree(line);
        String batch = input.required("batch_id").asString(), code = input.required("wind_code").asString();
        String measure = input.required("measure").asString(), model = input.required("model_version").asString();
        String feature = input.required("feature_version").asString();
        var day = LocalDate.parse(input.required("trade_date").asString());
        require(batch.matches(SHA) && code.matches("[a-zA-Z0-9._-]{1,48}") && MEASURES.contains(measure),
                "Invalid market identity");
        require(VERSION.equals(input.required("risk_version").asString()) && feature.equals("guoyuan-daily-v1"),
                "Feature version mismatch");
        require(input.path("simulated").isBoolean() && input.get("simulated").asBoolean() == rule.example(),
                "Example and historical data must stay separate");
        String trainEnd = rule.example() ? null : input.required("train_end").asString();
        if (rule.example()) require("example-momentum-v1".equals(model), "Unknown example model");
        else require(model.matches(SHA) && "2023-12-31".equals(trainEnd) && day.isAfter(LocalDate.parse(trainEnd)),
                "Invalid model version or date");
        double high = number(input.required("volatility_95"));
        double[] x = vector(input.required("factors"), FIELDS.size(), true);
        double[] prior = input.required("prior").isNull() ? null : vector(input.required("prior"), x.length, true);
        require(high > 0 && Math.abs(x[0] - number(input.required("volatility_20")) / high) < 1e-10,
                "Inconsistent volatility scale");
        require(x[9] == (measure.equals("yield") ? 1. : 0.) && (prior == null || prior[9] == x[9]), "Bad unit");
        boolean base = prior != null && prior[0] <= 1 && x[0] > 1;
        boolean surge = prior != null && !rule.shock(prior) && rule.shock(x);
        String event = base || surge ? id(batch, code, measure, day.toString(), "high_volatility",
                feature, model, rule.version()) : null;
        long round = input.path("replay_round").asLong(0);
        require(round >= 0, "Invalid replay round");
        if (event != null && round != 0) event = id(event, Long.toString(round));
        var row = json.createObjectNode();
        if (round != 0) row.put("replay_round", round);
        for (String field : new String[]{"batch_id","wind_code","display_name","trade_date","measure","unit",
                "feature_version","model_version","source_file_id","source_line","available_at","simulated",
                "volatility_20","volatility_95","change_unit","state","state_name","kafka_partition",
                "kafka_offset","risk_version"}) row.set(field, input.required(field));
        double score = rule.score(x);
        row.put("replay", true).put("profile", rule.profile()).put("rule_version", rule.version())
                .put("kind", "high_volatility").put("event_id", event).put("score", score)
                .put("watch", score > rule.watch()).put("watch_threshold", rule.watch())
                .put("score_threshold", rule.cutoff()).put("shock", x[4]).put("shock_gate", rule.gate())
                .put("crossing", base).put("new_shock", surge);
        if (prior != null) {
            row.put("previous_score", rule.score(prior)).put("previous_shock", prior[4])
                    .put("previous_volatility_20", prior[0] * high);
        }
        return new Decision(batch, code, measure, day, model, id(line), high, trainEnd, event,
                json.writeValueAsString(row), round);
    }
}
