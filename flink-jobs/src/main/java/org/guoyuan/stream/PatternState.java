package org.guoyuan.stream;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Keyed CEP over sealed observations. A shock can be consumed at most once, on a later day. */
public final class PatternState {
    static final String VERSION = "guoyuan-events-v1";
    public String ruleId, stable, candidate, candidateDay, shockDay;
    public int repetitions, age;
    public double previousMean, previousStd, shockScore;

    record Rules(double z, int confirmation, int horizon, String id) {
        static Rules from(Map<String, String> options) throws Exception {
            double z = Double.parseDouble(options.getOrDefault("EVENT_Z", "3"));
            int confirmation = Integer.parseInt(options.getOrDefault("EVENT_CONFIRM", "2"));
            int horizon = Integer.parseInt(options.getOrDefault("EVENT_HORIZON", "5"));
            Observation.require(z >= 1 && z <= 20 && confirmation >= 1 && confirmation <= 20
                    && horizon > 0 && horizon <= 60, "Invalid event policy");
            return new Rules(z, confirmation, horizon, Replay.hash(
                    VERSION + "|" + Indicators.VERSION + "|" + z + "|" + confirmation + "|" + horizon));
        }
    }

    void update(Map<String, Object> row, List<Double> changes, Rules rules) throws Exception {
        Observation.require(ruleId == null || ruleId.equals(rules.id()), "Event rules changed within a savepoint");
        ruleId = rules.id();
        row.put("event_version", VERSION);
        row.put("event_rule_id", ruleId);
        row.put("event_z", rules.z());
        row.put("event_confirm", rules.confirmation());
        row.put("event_horizon", rules.horizon());
        List<String> events = new ArrayList<>();
        row.put("event_types", events);
        if (Integer.valueOf(1).equals(row.get("macd_cross"))) events.add("macd_bullish");
        if (Integer.valueOf(-1).equals(row.get("macd_cross"))) events.add("macd_bearish");

        // Score today before advancing the baseline. An invalid window breaks the chain.
        Double score = null;
        if (changes.size() == 20) {
            if (previousStd > 0) {
                score = (changes.get(19) - previousMean) / previousStd;
                row.put("anomaly_z_20", score);
                if (Math.abs(score) >= rules.z()) events.add(score > 0 ? "shock_up" : "shock_down");
            }
            previousMean = changes.stream().mapToDouble(Double::doubleValue).average().orElseThrow();
            previousStd = (double) row.get("volatility_20");
        } else {
            previousStd = 0;
        }

        String day = (String) row.get("trade_date");
        String current = (String) row.get("state_name");
        if (current == null || changes.size() != 20) {
            stable = candidate = candidateDay = shockDay = null;
            repetitions = age = 0;
        } else {
            if (shockDay != null && ++age > rules.horizon()) shockDay = null;
            if (current.equals(stable)) {
                repetitions = 0;
                candidate = candidateDay = null;
            } else {
                if (!current.equals(candidate)) {
                    candidate = current;
                    candidateDay = day;
                    repetitions = 0;
                }
                if (++repetitions >= rules.confirmation()) {
                    if (stable != null) {
                        row.put("previous_state_name", stable);
                        row.put("switch_start", candidateDay);
                        events.add("regime_switch");
                        if (shockDay != null) {
                            events.add("shock_then_switch");
                            row.put("cep_start", shockDay);
                            row.put("cep_start_z", shockScore);
                            shockDay = null;
                        }
                    }
                    stable = current;
                    candidate = candidateDay = null;
                    repetitions = 0;
                }
            }
            if (score != null && Math.abs(score) >= rules.z()) {
                shockDay = day;
                shockScore = score;
                age = 0;
            }
        }

        if (!events.isEmpty()) {
            String identity = String.join("|", row.get("batch_id").toString(), row.get("wind_code").toString(),
                    row.get("measure").toString(), day, ruleId, String.valueOf(row.get("model_version")));
            row.put("event_id", Replay.hash(identity));
        }
    }
}
