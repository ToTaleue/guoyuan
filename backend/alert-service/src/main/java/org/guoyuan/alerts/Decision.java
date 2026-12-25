package org.guoyuan.alerts;

import java.time.LocalDate;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.guoyuan.alerts.Policy.*;

/** Pure rule evaluation. Identical features, version and profile always yield the same event ID. */
record Decision(String batch, String code, String measure, LocalDate day, String model, String inputHash,
                double volatility95, String trainEnd, String eventId, String payload) {
    private static final Set<String> MEASURES = Set.of("close", "yield");
    private static final String SHA = "[a-f0-9]{64}";

    private static String eventKey(String batch, String code, String measure, LocalDate day, String feature,
                                   String model, Policy rule) {
        return id(batch, code, measure, day.toString(), "high_volatility", feature, model, rule.version());
    }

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
        String event = base || surge ? eventKey(batch, code, measure, day, feature, model, rule) : null;
        var row = json.createObjectNode();
        for (String field : new String[]{"batch_id","wind_code","display_name","trade_date","measure","unit",
                "feature_version","model_version","source_file_id","source_line","available_at","simulated",
                "volatility_20","volatility_95","change_unit","state","state_name","kafka_partition",
                "kafka_offset","risk_version"}) row.set(field, input.required(field));
        double score = rule.score(x);
        Double priorScore = prior == null ? null : rule.score(prior);
        row.put("replay", true).put("profile", rule.profile()).put("rule_version", rule.version())
                .put("kind", "high_volatility").put("event_id", event).put("score", score)
                .put("watch", score > rule.watch()).put("watch_threshold", rule.watch())
                .put("watch_entry", priorScore != null && priorScore <= rule.watch() && score > rule.watch())
                .put("score_threshold", rule.cutoff()).put("shock", x[4]).put("shock_gate", rule.gate())
                .put("crossing", base).put("new_shock", surge);
        if (prior != null) {
            row.put("previous_score", priorScore).put("previous_shock", prior[4])
                    .put("previous_volatility_20", prior[0] * high);
        }
        return new Decision(batch, code, measure, day, model, id(line), high, trainEnd, event,
                json.writeValueAsString(row));
    }

    record Timed(Decision decision, int remaining) {}

    /** Consume one valid observation. Missing prior factors break a continuous risk window. */
    Timed withReminder(Policy policy, int cooldown, ObjectMapper json) {
        var setting = policy.persistence();
        require(setting != null && cooldown >= 0 && cooldown < setting.gap(), "Invalid reminder state");
        ObjectNode row = (ObjectNode) json.readTree(payload);
        if (!row.has("previous_score")) cooldown = 0;
        boolean extra = eventId == null && cooldown == 0 && row.has("previous_score")
                && row.get("previous_score").asDouble() >= setting.threshold()
                && row.required("score").asDouble() >= setting.threshold();
        String event = extra ? eventKey(batch, code, measure, day, row.required("feature_version").asString(),
                model, policy) : eventId;
        int remaining = event != null ? setting.gap() - 1 : Math.max(0, cooldown - 1);
        row.put("persistent_reminder", extra).put("reminder_threshold", setting.threshold())
                .put("reminder_gap", setting.gap()).put("cooldown_remaining", remaining).put("event_id", event);
        return new Timed(new Decision(batch, code, measure, day, model, inputHash, volatility95, trainEnd,
                event, json.writeValueAsString(row)), remaining);
    }
}
