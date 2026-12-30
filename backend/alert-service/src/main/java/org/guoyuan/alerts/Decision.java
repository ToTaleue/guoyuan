package org.guoyuan.alerts;

import java.time.LocalDate;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.guoyuan.alerts.Policy.*;

/** Pure rule evaluation. Identical features, version and profile always yield the same event ID. */
record Decision(String batch, String code, String measure, LocalDate day, String model, String inputHash,
                double volatility95, String trainEnd, String eventId, String payload, long replayRound) {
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
        if (rule.onset() != null) {
            row.put("onset_threshold", rule.onset().threshold()).put("onset_gap", rule.onset().gap())
                    .put("onset_quiet", rule.onset().quiet()).put("onset_version", OnsetModel.VERSION);
            if (prior == null) row.putNull("onset_score");
            else row.put("onset_score", rule.onset().score(x, prior));
        }
        return new Decision(batch, code, measure, day, model, id(line), high, trainEnd, event,
                json.writeValueAsString(row), round);
    }

    record Timing(int remaining, int quiet, int onsetRemaining) {
        static final Timing EMPTY = new Timing(0, 0, 0);

        static Timing read(JsonNode last, Policy policy) {
            int remaining = counter(last, "cooldown_remaining", policy.persistence().gap() - 1);
            var onset = policy.onset();
            return onset == null ? new Timing(remaining, 0, 0) : new Timing(remaining,
                    counter(last, "quiet_observations", onset.quiet()),
                    counter(last, "onset_remaining", onset.gap() - 1));
        }

        private static int counter(JsonNode last, String key, int max) {
            var n = last.path(key);
            require(n.isIntegralNumber() && n.asDouble() >= 0 && n.asDouble() <= max, "Invalid " + key);
            return n.asInt();
        }
    }
    record Timed(Decision decision, Timing timing) {}

    /** Consume one valid observation. Missing prior factors break a continuous risk window. */
    Timed withReminder(Policy policy, Timing timing, ObjectMapper json) {
        var setting = policy.persistence();
        int cooldown = timing.remaining();
        require(setting != null && cooldown >= 0 && cooldown < setting.gap(), "Invalid reminder state");
        ObjectNode row = (ObjectNode) json.readTree(payload);
        if (!row.has("previous_score")) cooldown = 0;
        boolean extra = eventId == null && cooldown == 0 && row.has("previous_score")
                && row.get("previous_score").asDouble() >= setting.threshold()
                && row.required("score").asDouble() >= setting.threshold();
        // The baseline advances independently. An onset must never suppress an existing alert.
        boolean baseline = eventId != null || extra;
        int remaining = baseline ? setting.gap() - 1 : Math.max(0, cooldown - 1);
        int quiet = 0, wait = 0;
        boolean first = false;
        var onset = policy.onset();
        if (onset != null) {
            boolean contiguous = row.has("previous_score");
            int prior = contiguous ? timing.quiet() : 0;
            int pending = contiguous ? timing.onsetRemaining() : 0;
            boolean ready = !baseline && prior == onset.quiet();
            first = ready && pending == 0 && number(row.required("onset_score")) > onset.threshold();
            quiet = baseline ? 0 : Math.min(onset.quiet(), prior + 1);
            wait = first ? onset.gap() - 1 : Math.max(0, pending - 1);
            row.put("onset_alert", first).put("onset_ready", ready)
                    .put("quiet_observations", quiet).put("onset_remaining", wait);
        }
        String event = extra || first ? eventKey(batch, code, measure, day, row.required("feature_version").asString(),
                model, policy) : eventId;
        if ((extra || first) && replayRound != 0) event = id(event, Long.toString(replayRound));
        row.put("persistent_reminder", extra).put("reminder_threshold", setting.threshold())
                .put("reminder_gap", setting.gap()).put("cooldown_remaining", remaining).put("event_id", event);
        return new Timed(new Decision(batch, code, measure, day, model, inputHash, volatility95, trainEnd,
                event, json.writeValueAsString(row), replayRound), new Timing(remaining, quiet, wait));
    }
}
