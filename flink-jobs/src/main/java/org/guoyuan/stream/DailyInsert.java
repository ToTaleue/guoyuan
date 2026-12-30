package org.guoyuan.stream;

import java.io.IOException;
import java.io.StringWriter;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Column order shared by the daily table and the warehouse Null input table. */
final class DailyInsert {
    static final List<String> COLUMNS = List.of(
            "batch_id", "wind_code", "display_name", "trade_date", "measure",
            "unit", "value", "source_file_id", "source_line", "source_available_at",
            "available_at", "revision", "kafka_partition", "kafka_offset", "simulated",
            "feature_version", "change_unit", "window_status", "sample_count", "return_1d",
            "yield_change_1d_bp", "volatility_20", "momentum_20", "drawdown_20", "reversal_5",
            "ma_20", "trend_20", "upper_20", "lower_20", "breakout",
            "indicator_version", "indicator_samples", "ema_12", "ema_26", "ema_50",
            "macd_dif", "macd_dea", "macd_hist_2x", "macd_cross", "rsi_14",
            "bollinger_lower_20", "bollinger_mid_20", "bollinger_upper_20", "downside_volatility_20", "volatility_percentile_252",
            "model_version", "state", "state_name", "distance", "separation",
            "runner_up_name", "distance_margin_sq", "model_features", "feature_contributions", "model_train_end",
            "event_version", "event_rule_id", "event_z", "event_confirm", "event_horizon",
            "event_id", "event_types", "anomaly_z_20", "previous_state_name", "switch_start",
            "cep_start", "cep_start_z", "producer_ms", "feature_calc_ns", "state_inference_ns",
            "volatility_95");
    private static final Set<String> ARRAYS = Set.of("model_features", "feature_contributions", "event_types");

    private DailyInsert() {}

    static String encode(Map<String, Object> row) throws IOException {
        var output = new StringWriter(1024);
        try (var json = Observation.JSON.getFactory().createGenerator(output)) {
            json.writeStartArray();
            for (String column : COLUMNS) {
                Object value = row.get(column);
                if (value == null && ARRAYS.contains(column)) {
                    json.writeStartArray();
                    json.writeEndArray();
                } else {
                    json.writeObject(value);
                }
            }
            json.writeEndArray();
        }
        return output.toString();
    }
}
