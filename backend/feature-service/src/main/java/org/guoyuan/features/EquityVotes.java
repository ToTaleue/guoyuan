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
            vote.put("model_label", label(models, aggressive, defensive));
        }
    }
}
