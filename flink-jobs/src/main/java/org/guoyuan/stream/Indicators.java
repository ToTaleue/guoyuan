package org.guoyuan.stream;

import java.util.List;
import java.util.Map;

/** Price-level indicators are independent of the return window and the frozen daily-v1 model. */
public final class Indicators {
    static final String VERSION = "guoyuan-indicators-v1";

    // Flink POJO fields form the checkpointed state. EMA accumulators hold a sum until seeding.
    public int count;
    public double fast, slow, longTerm, signal, lastGap;
    public double priorPrice, gain, loss;
    public double[] volatilities = new double[252];
    public int validVolatilityCount;

    void update(List<Observation> window, List<Double> changes, Map<String, Object> row) {
        var observation = window.get(window.size() - 1);
        row.put("indicator_version", VERSION);
        if ("close".equals(observation.measure)) {
            price(Double.parseDouble(observation.value), row);
            if (window.size() >= 20) {
                double mid = (double) row.get("ma_20"), sum = 0;
                for (int i = window.size() - 20; i < window.size(); i++) {
                    double deviation = Double.parseDouble(window.get(i).value) - mid;
                    sum += deviation * deviation;
                }
                double width = 2 * Math.sqrt(sum / 20);
                row.put("bollinger_mid_20", mid);
                row.put("bollinger_upper_20", mid + width);
                row.put("bollinger_lower_20", mid - width);
            }
        }
        if (changes.size() != 20) {
            validVolatilityCount = 0;
            return;
        }
        double negativeSquares = 0;
        for (double change : changes) if (change < 0) negativeSquares += change * change;
        row.put("downside_volatility_20", Math.sqrt(negativeSquares / 20));
        double vol = (double) row.get("volatility_20");
        volatilities[validVolatilityCount++ % 252] = vol;
        if (validVolatilityCount >= 252) {
            int less = 0, equal = 0;
            for (double v : volatilities) {
                // Subsequent windows can contain the same multiset in a different order.
                // Do not turn a rounding difference in the summation into half a rank.
                if (Math.abs(v - vol) <= 1e-12 * Math.max(Math.abs(v), Math.abs(vol))) equal++;
                else if (v < vol) less++;
            }
            row.put("volatility_percentile_252", (less + 0.5 * equal) / 252);
        }
    }

    private static double ema(double previous, double value, int n, int period) {
        if (n < period) return previous + value;
        if (n == period) return (previous + value) / period;
        return previous + (value - previous) * (2.0 / (period + 1));
    }

    void price(double value, Map<String, Object> row) {
        count++;
        if (count > 1) {
            double delta = value - priorPrice;
            gain = wilder(gain, Math.max(delta, 0), count - 1);
            loss = wilder(loss, Math.max(-delta, 0), count - 1);
            if (count >= 15) row.put("rsi_14", gain + loss == 0 ? 50 : 100 * (gain / (gain + loss)));
        }
        priorPrice = value;
        fast = ema(fast, value, count, 12);
        slow = ema(slow, value, count, 26);
        longTerm = ema(longTerm, value, count, 50);
        row.put("indicator_samples", count);
        if (count >= 12) row.put("ema_12", fast);
        if (count >= 50) row.put("ema_50", longTerm);
        if (count < 26) return;
        double dif = fast - slow;
        row.put("ema_26", slow);
        row.put("macd_dif", dif);
        signal = ema(signal, dif, count - 25, 9);
        if (count < 34) return;
        double gap = dif - signal;
        row.put("macd_dea", signal);
        row.put("macd_hist_2x", 2 * gap);
        if (count >= 35) {
            int cross = gap > 0 && lastGap <= 0 ? 1 : gap < 0 && lastGap >= 0 ? -1 : 0;
            row.put("macd_cross", cross);
        }
        lastGap = gap;
    }

    private static double wilder(double prior, double value, int n) {
        if (n < 14) return prior + value;
        return n == 14 ? (prior + value) / 14 : (13 * prior + value) / 14;
    }
}
