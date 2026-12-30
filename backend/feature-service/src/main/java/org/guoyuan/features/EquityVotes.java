package org.guoyuan.features;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Same-day explanation of the offline comparison in regime.batch.compare_equities. */
final class EquityVotes {
    private EquityVotes() {}

    private static String label(int valid, int up, int down) {
        if (valid != 4) return null;
        return up >= 3 ? "偏多" : down >= 3 ? "偏空" : "震荡／分化";
    }

    static void attach(List<JsonNode> groups, List<JsonNode> daily) {
        Map<String, Map<String, JsonNode>> dates = new HashMap<>();
        for (var asset : daily) {
            var quotes = dates.computeIfAbsent(asset.required("trade_date").asString(), key -> new HashMap<>());
            if (quotes.put(asset.required("wind_code").asString(), asset) != null)
                throw new IllegalStateException("Duplicate equity vote");
        }
        for (JsonNode group : groups) {
            var quotes = dates.getOrDefault(group.required("trade_date").asString(), Map.of());
            var vote = ((ObjectNode) group).putObject("equity_votes");
            var members = vote.putArray("members");
            int rules = 0, bullish = 0, bearish = 0, models = 0, aggressive = 0, defensive = 0;
            int enhanced = 0, valid = 0, positive = 0, strong = 0;
            for (var code : group.required("equity_codes")) {
                var member = members.addObject();
                member.put("wind_code", code.asString());
                member.put("measure", "close");
                member.putNull("reference_vote");
                member.putNull("state");
                var quote = quotes.get(code.asString());
                if (quote != null && quote.required("simulated").asBoolean()) quote = null;
                for (var field : List.of("source_available_at", "available_at", "sample_count", "window_status"))
                    member.set(field, quote == null ? null : quote.get(field));
                if (quote == null) continue;
                if (quote.path("equity_inputs").asBoolean(false)) enhanced++;
                if ("ok".equals(quote.path("window_status").asString(""))
                        && quote.path("momentum_20").isNumber() && quote.path("rsi_14").isNumber()) {
                    valid++;
                    member.set("momentum_20", quote.get("momentum_20"));
                    member.set("rsi_14", quote.get("rsi_14"));
                    if (quote.get("momentum_20").asDouble() > 0) positive++;
                    if (quote.get("rsi_14").asDouble() > 50) strong++;
                }
                for (var key : List.of("value", "ema_50", "macd_dif", "feature_version",
                        "indicator_version", "state", "state_name", "model_version")) {
                    member.set(key, quote.required(key));
                }
                if (quote.hasNonNull("ema_50") && quote.hasNonNull("macd_dif")) {
                    double dif = quote.get("macd_dif").asDouble();
                    double close = Double.parseDouble(quote.get("value").asString());
                    double ema = quote.get("ema_50").asDouble();
                    int direction = dif > 0 && close > ema ? 1 : dif < 0 && close < ema ? -1 : 0;
                    member.put("reference_vote", direction);
                    if (direction > 0) bullish++;
                    if (direction < 0) bearish++;
                    rules++;
                }
                if (quote.hasNonNull("state") && quote.hasNonNull("model_version")) {
                    int state = quote.get("state").asInt();
                    if (state == 2) aggressive++;
                    if (state == 0) defensive++;
                    models++;
                }
            }
            vote.put("reference_label", label(rules, bullish, bearish));
            String base = label(models, aggressive, defensive);
            vote.put("model_label", base);
            boolean aligned = valid == 4 && group.path("aligned").asBoolean(false);
            vote.put("positive_momentum_count", aligned ? Integer.valueOf(positive) : null);
            vote.put("strong_rsi_count", aligned ? Integer.valueOf(strong) : null);
            if (base == null || enhanced != 4) continue;

            // The independent reference vote is never an input to this decision.
            String reason = "unchanged";
            if (!aligned || group.path("sample_count").asInt(0) < 60
                    || !group.path("mean_correlation_60").isNumber() || !group.path("risk_appetite_20").isNumber()) {
                reason = "incomplete";
            } else if (defensive == 0 && positive >= 3 && strong >= 3) {
                if (aggressive == 2) reason = "two_votes";
                if (aggressive == 1 && group.get("mean_correlation_60").asDouble() >= 0.70
                        && group.get("risk_appetite_20").asDouble() >= 0) reason = "risk_on";
            }
            vote.put("context_version", "guoyuan-equity-context-v1");
            vote.put("context_label", reason.equals("two_votes") || reason.equals("risk_on") ? "偏多" : base);
            vote.put("context_reason", reason);
        }
    }
}
