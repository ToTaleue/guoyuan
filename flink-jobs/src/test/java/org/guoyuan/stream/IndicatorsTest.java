package org.guoyuan.stream;

import java.util.HashMap;
import java.util.ArrayList;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class IndicatorsTest {
    private final Indicators state = new Indicators();

    private Map<String, Object> tick(double price) {
        Map<String, Object> result = new HashMap<>();
        state.price(price, result);
        return result;
    }

    @Test void seededAveragesAndFirstPossibleCross() {
        for (int n = 1; n <= 34; n++) {
            var row = tick(n);
            assertEquals(n >= 12, row.containsKey("ema_12"));
            assertEquals(n >= 26, row.containsKey("ema_26"));
            assertEquals(n >= 34, row.containsKey("macd_dea"));
            assertNull(row.get("macd_cross"));
            if (n >= 12) assertEquals(n - 5.5, row.get("ema_12"));
            if (n >= 26) assertEquals(7d, row.get("macd_dif"));
            if (n == 34) {
                assertEquals(7d, row.get("macd_dea"));
                assertEquals(0d, row.get("macd_hist_2x"));
            }
        }
        var jump = tick(60);
        assertEquals(1, jump.get("macd_cross"));
        assertEquals(2 * ((double) jump.get("macd_dif") - (double) jump.get("macd_dea")),
                jump.get("macd_hist_2x"));
        assertEquals(0, tick(60).get("macd_cross"));
        assertEquals(-1, tick(-50).get("macd_cross"));
    }

    @Test void constantPriceDoesNotGenerateCrosses() {
        for (int i = 1; i <= 50; i++) {
            var row = tick(100);
            if (i >= 35) assertEquals(0, row.get("macd_cross"));
            if (i >= 15) assertEquals(50d, row.get("rsi_14"));
            assertEquals(i == 50, row.containsKey("ema_50"));
        }
    }

    @Test void bandsRiskAndTiesUseDifferentWindows() {
        var rows = new ArrayList<Observation>();
        for (int i = 1; i <= 272; i++) {
            var o = new Observation();
            o.measure = "close";
            o.value = i % 2 == 0 ? "11" : "10";
            o.wind_code = "A";
            rows.add(o);
            if (rows.size() > 21) rows.remove(0);
            var changes = new ArrayList<Double>();
            double[] prices = new double[rows.size()];
            var result = DailyFeatures.compute(rows, changes, prices);
            state.update(false, rows.size(), prices, changes, result);
            if (i == 15) assertEquals(50.0, result.get("rsi_14"));
            if (i >= 20) {
                assertEquals(10.5, result.get("bollinger_mid_20"));
                assertEquals(11.5, result.get("bollinger_upper_20"));
                assertEquals(9.5, result.get("bollinger_lower_20"));
            }
            if (i >= 21) assertEquals(1 / (11 * Math.sqrt(2)),
                    (double) result.get("downside_volatility_20"), 1e-14);
            if (i < 272) assertNull(result.get("volatility_percentile_252"));
            else assertEquals(0.5, result.get("volatility_percentile_252"));
        }
    }
}
