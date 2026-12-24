package org.guoyuan.stream;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class MarketGroupsTest {
    private final MarketGroups.History history = new MarketGroups.History();

    @Test void acceptsIndicatorPrecisionIndependentlyFromPrice() throws Exception {
        var o = Replay.example(0, 0, LocalDate.of(2020, 1, 1));
        o.simulated = false;
        var t = new Observation.Turnover();
        t.batch_id = "e".repeat(64);
        t.source_file_id = "f".repeat(64);
        t.source_column = "B";
        t.source_sheet = "Sheet1";
        t.source_row = 2;
        t.trillion = "1.01234567891234567890";
        o.turnover = t;
        assertEquals(t.trillion, Observation.parse(Observation.JSON.writeValueAsBytes(o), 0, 3).turnover.trillion);
        t.trillion += "2";
        assertThrows(IllegalArgumentException.class, () ->
                Observation.parse(Observation.JSON.writeValueAsBytes(o), 0, 4));
    }

    private Map<String, Object> day(int day, int count, boolean flat) {
        var list = new ArrayList<Observation>();
        String date = LocalDate.of(2020, 1, 1).plusDays(day).toString();
        for (int k = 0; k < count; k++) {
            Observation o = new Observation();
            o.wind_code = k < 4 ? MarketGroups.EQUITY.get(k) : MarketGroups.BONDS.get(k - 4);
            o.value = k < 4 ? String.valueOf(100 + (flat && k == 1 ? 0 : day * (k == 2 ? 2 : 1))) :
                    String.valueOf(2 + (k - 4) * 0.125);
            o.measure = k < 4 ? "close" : "yield";
            o.trade_date = date;
            o.batch_id = "batch";
            if (k == 0) {
                o.turnover = new Observation.Turnover();
                o.turnover.batch_id = "indicators";
                o.turnover.trillion = day == 20 ? "3" : "2";
            }
            assertTrue(MarketGroups.accepts(o));
            list.add(o);
        }
        return MarketGroups.reduce("batch", date, list, history);
    }

    @Test void independentIndicatorCanContinueAfterAssetDates() {
        day(0, 4, false);
        var indicator = new Observation();
        indicator.kind = "market_indicator";
        indicator.indicator_code = "commodity_futures_turnover";
        indicator.observation_date = "2020-01-02";
        indicator.value = "3.012345678901";
        indicator.unit = "万亿元";
        indicator.batch_id = "indicators";
        indicator.source_file_id = "f".repeat(64);
        indicator.source_row = 3;
        var row = MarketGroups.reduce("market-groups", "2020-01-02", List.of(indicator), history);
        assertEquals("batch", row.get("batch_id"));
        assertEquals("indicators", row.get("turnover_batch_id"));
        assertEquals(3.012345678901, row.get("turnover_trillion"));
    }

    @Test void pairsMatureSeparatelyAndTurnoverExcludesToday() {
        for (int i = 0; i < 20; i++) {
            var row = day(i, 4, false);
            assertNull(row.get("risk_appetite_20"));
            assertNull(row.get("liquidity_20"));
        }
        var row = day(20, 7, false);
        assertEquals(0.2, (double) row.get("risk_appetite_20"), 1e-14);
        assertEquals(0.5, row.get("liquidity_20"));
        assertEquals(25.0, row.get("spread_10y_1y_bp"));
        assertEquals(12.5, row.get("spread_5y_1y_bp"));
        assertNull(row.get("spread_30y_10y_bp"));
        assertEquals(12.5, day(21, 8, false).get("spread_30y_10y_bp"));
    }

    @Test void requireIdenticalIntervalsAndCompleteWindow() {
        for (int i = 0; i < 60; i++) assertNull(day(i, 4, false).get("mean_correlation_60"));
        assertEquals(59, day(60, 3, false).get("sample_count"));
        assertEquals(59, day(61, 4, false).get("sample_count"));
        var row = day(62, 4, false);
        assertTrue((double) row.get("mean_correlation_60") > 0.9);
        assertEquals(1, ((Double[]) row.get("correlation_60"))[1], 1e-14);
        var cov = (Double[]) row.get("covariance_60");
        assertEquals(cov[2], cov[8]);
        assertTrue(cov[0] > 0);
        assertNull(day(63, 1, false).get("mean_correlation_60"));
        assertThrows(IllegalArgumentException.class, () ->
                MarketGroups.reduce("bad", "2024-01-01", List.of(new Observation()), history));
    }

    @Test void zeroVarianceIsNotZeroCorrelation() {
        for (int i = 0; i < 60; i++) day(i, 4, true);
        var row = day(60, 4, true);
        assertNull(row.get("mean_correlation_60"));
        assertNull(((Double[]) row.get("correlation_60"))[1]);
        assertEquals(0d, ((Double[]) row.get("covariance_60"))[1]);
    }
}
