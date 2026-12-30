package org.guoyuan.stream;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Match the guoyuan-daily-v1 batch feature contract, including warm-up and signed closes. */
final class DailyFeatures {
    static final String VERSION = "guoyuan-daily-v1";

    private DailyFeatures() {}

    static Map<String, Object> identity(Observation o) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("batch_id", o.batch_id);
        if (o.replayRound != 0) row.put("replay_round", o.replayRound);
        row.put("wind_code", o.wind_code);
        row.put("display_name", o.display_name);
        row.put("trade_date", o.trade_date);
        row.put("measure", o.measure);
        row.put("unit", o.unit);
        row.put("value", o.value);
        row.put("source_file_id", o.source_file_id);
        row.put("source_line", o.source_line);
        row.put("source_available_at", o.available_at);
        row.put("revision", o.revision);
        row.put("kafka_partition", o.partition);
        row.put("kafka_offset", o.offset);
        row.put("simulated", o.simulated);
        row.put("feature_version", VERSION);
        return row;
    }

    static Map<String, Object> compute(List<Observation> window) {
        return compute(window, new ArrayList<>(20), new double[window.size()]);
    }

    static Map<String, Object> compute(List<Observation> window, List<Double> changes, double[] x) {
        Observation.require(changes.isEmpty(), "Expected an empty change buffer");
        int n = window.size();
        Observation.require(n > 0 && n <= 21, "Expected 1 to 21 observations");
        Observation current = window.get(n - 1);
        boolean bond = current.measure.equals("yield");
        var row = identity(current);
        BigDecimal previousYield = null, currentYield = null, firstYield = null, peak = null;
        Double last = null;
        boolean known = true, positive = true;
        Instant latest = Instant.MIN;
        for (int i = 0; i < n; i++) {
            Observation o = window.get(i);
            if (bond) {
                currentYield = new BigDecimal(o.value);
                if (i == 0) firstYield = currentYield;
                if (i >= n - 20) peak = peak == null ? currentYield : peak.max(currentYield);
            } else {
                x[i] = Double.parseDouble(o.value);
                positive &= x[i] > 0;
            }
            if (o.available_at == null) known = false;
            else if (known) {
                Instant t = Instant.parse(o.available_at);
                if (t.isAfter(latest)) latest = t;
            }
            if (i == 0) {
                previousYield = currentYield;
                continue;
            }
            last = null;
            if (bond) {
                last = bp(currentYield, previousYield);
                previousYield = currentYield;
            }
            else if (x[i] > 0 && x[i - 1] > 0) last = x[i] / x[i - 1] - 1;
            if (last != null) changes.add(last);
        }
        row.put("available_at", known ? latest.toString() : null);
        row.put("change_unit", bond ? "bp" : "ratio");
        row.put("sample_count", changes.size());
        row.put("window_status", !bond && !positive ? "nonpositive_price" : n < 21 ? "warmup" : "ok");
        row.put("return_1d", bond ? null : last);
        row.put("yield_change_1d_bp", bond ? last : null);
        row.put("volatility_20", changes.size() == 20 ? std(changes) : null);
        double now = x[n - 1];
        if (n == 21) {
            if (bond) row.put("momentum_20", bp(currentYield, firstYield));
            else {
                double high = max(x, 0, 20), low = min(x, 0, 20);
                row.put("upper_20", high);
                row.put("lower_20", low);
                row.put("breakout", now > high ? 1 : now < low ? -1 : 0);
                if (positive) row.put("momentum_20", now / x[0] - 1);
            }
        }
        if (n >= 20) {
            if (bond) {
                row.put("drawdown_20", bp(currentYield, peak));
            } else {
                double mean = java.util.Arrays.stream(x, n - 20, n).sum() / 20;
                row.put("ma_20", mean);
                if (min(x, n - 20, n) > 0) {
                    row.put("trend_20", now / mean - 1);
                    row.put("drawdown_20", now / max(x, n - 20, n) - 1);
                }
            }
        }
        if (!bond && n >= 6 && min(x, n - 6, n) > 0) row.put("reversal_5", -(now / x[n - 6] - 1));
        return row;
    }

    private static double bp(BigDecimal a, BigDecimal b) {
        return a.subtract(b).movePointRight(2).doubleValue();
    }

    private static double min(double[] x, int start, int end) {
        double v = x[start];
        for (int i = start + 1; i < end; i++) v = Math.min(v, x[i]);
        return v;
    }

    private static double max(double[] x, int start, int end) {
        double v = x[start];
        for (int i = start + 1; i < end; i++) v = Math.max(v, x[i]);
        return v;
    }

    static double std(List<Double> x) {
        double mean = x.stream().mapToDouble(Double::doubleValue).average().orElseThrow();
        double sum = x.stream().mapToDouble(v -> (v - mean) * (v - mean)).sum();
        return Math.sqrt(sum / (x.size() - 1));
    }
}
