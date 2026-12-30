package org.guoyuan.stream;

import java.util.List;
import java.util.Map;

/** Normalize intra-asset changes only. No calibrated alert threshold or future label belongs in Flink. */
final class RiskFactors {
    static final String VERSION = "volatility-risk-v1";
    static final String TOPIC = "guoyuan.risk.features.v1";

    private RiskFactors() {}

    static double[] vector(List<Double> changes, boolean bond, double scale) {
        Observation.require(changes.size() == 20 && scale > 0 && Double.isFinite(scale), "Invalid risk window");
        List<Double> last = changes.subList(15, 20);
        double now = changes.get(19);
        double[] x = {
            DailyFeatures.std(changes), DailyFeatures.std(changes.subList(10, 20)), DailyFeatures.std(last),
            Math.sqrt(changes.subList(17, 20).stream().mapToDouble(d -> d*d).average().orElseThrow()),
            Math.abs(now), last.stream().mapToDouble(Math::abs).average().orElseThrow(),
            changes.stream().mapToDouble(Math::abs).average().orElseThrow(),
            bond ? 0 : Math.max(0, -now),
            bond ? 0 : Math.max(0, -last.stream().mapToDouble(d -> d).average().orElseThrow()),
            bond ? 1 : 0,
        };
        for (int i = 0; i < x.length-1; i++) x[i] /= scale;
        return x;
    }

    static String message(Map<String,Object> row, double[] current, double[] previous, double high,
                          String trainingEnd) throws Exception {
        Map<String,Object> payload = new java.util.LinkedHashMap<>();
        for (String field : List.of("batch_id","wind_code","display_name","trade_date","measure","unit",
                "feature_version","model_version","source_file_id","source_line","available_at","simulated",
                "volatility_20","change_unit","state","state_name","kafka_partition","kafka_offset")) {
            payload.put(field, row.get(field));
        }
        if (row.containsKey("replay_round")) payload.put("replay_round", row.get("replay_round"));
        payload.put("risk_version", VERSION);
        payload.put("train_end", trainingEnd);
        payload.put("volatility_95", high);
        payload.put("factors", current);
        payload.put("prior", previous);
        return Observation.JSON.writeValueAsString(payload);
    }
}
