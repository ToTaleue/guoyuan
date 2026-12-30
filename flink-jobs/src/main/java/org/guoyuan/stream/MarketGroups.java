package org.guoyuan.stream;

import java.math.BigDecimal;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.flink.api.common.state.ValueStateDescriptor;
import org.apache.flink.streaming.api.functions.windowing.ProcessWindowFunction;
import org.apache.flink.streaming.api.windowing.windows.TimeWindow;
import org.apache.flink.util.Collector;

/** One pane per batch/day, downstream of the revision-resolved asset windows. */
public final class MarketGroups extends ProcessWindowFunction<Observation, String, String, TimeWindow> {
    static final String VERSION = "guoyuan-groups-v1";
    static final List<String> EQUITY = List.of("000300.SH", "000905.SH", "000852.SH", "399006.SZ");
    static final List<String> BONDS = List.of("S0059744", "S0059747", "S0059749", "S0059752");

    static boolean accepts(Observation o) {
        return o.isMarketIndicator() || o.turnover != null || EQUITY.contains(o.wind_code) || BONDS.contains(o.wind_code);
    }

    /** Only fixed-sized arrays are retained across days. No partially closed window enters these rings. */
    public static final class History {
        public String lastDay, lastAssetBatch, turnoverBatch;
        public String[] previousDays = new String[4];
        public double[] previous = new double[4], returns = new double[240], pairs = new double[42],
                turnover = new double[20];
        public int returnCount, pairCount, turnoverCount;
    }

    @Override
    public void process(String batch, Context ctx, Iterable<Observation> observations, Collector<String> out)
            throws Exception {
        var stored = ctx.globalState().getState(new ValueStateDescriptor<>("aligned-days-v1", History.class));
        History h = stored.value();
        if (h == null) h = new History();
        var first = observations.iterator().next();
        String day = first.day();
        if (h.lastDay != null && h.lastDay.compareTo(day) >= 0) return;
        var row = reduce(batch, day, observations, h);
        if (first.replayRound != 0) row.put("replay_round", first.replayRound);
        stored.update(h);
        out.collect(Observation.JSON.writeValueAsString(row));
    }

    static Map<String, Object> reduce(String batch, String day, Iterable<Observation> observations, History h) {
        var row = new LinkedHashMap<String, Object>();
        row.put("trade_date", day);
        row.put("group_version", VERSION);
        row.put("equity_codes", EQUITY);
        Double[] equities = new Double[4];
        BigDecimal[] bonds = new BigDecimal[4];
        Observation marketIndicator = null;
        Observation.Turnover legacyTurnover = null;
        String assetBatch = null;
        int stockCount = 0, bondCount = 0;
        for (var o : observations) {
            Observation.require(day.equals(o.day()), "Different day");
            if (o.isMarketIndicator()) {
                Observation.require(marketIndicator == null, "Multiple daily market indicators");
                marketIndicator = o;
                continue;
            }
            if (o.turnover != null) {
                Observation.require(legacyTurnover == null, "Multiple daily turnover observations");
                legacyTurnover = o.turnover;
            }
            Observation.require(assetBatch == null || assetBatch.equals(o.batch_id), "Asset batch changed");
            assetBatch = o.batch_id;
            int e = EQUITY.indexOf(o.wind_code), b = BONDS.indexOf(o.wind_code);
            if (e >= 0) {
                Observation.require("close".equals(o.measure) && equities[e] == null, "Invalid equity leg");
                equities[e] = Double.valueOf(o.value);
                stockCount++;
            }
            if (b >= 0) {
                Observation.require("yield".equals(o.measure) && bonds[b] == null, "Invalid curve leg");
                bonds[b] = new BigDecimal(o.value);
                bondCount++;
            }
        }
        String outputBatch = assetBatch != null ? assetBatch : h.lastAssetBatch;
        Observation.require(outputBatch != null, "Missing asset batch for market group");
        row.put("batch_id", outputBatch);
        if (assetBatch != null) h.lastAssetBatch = assetBatch;
        row.put("equity_count", stockCount);
        row.put("curve_count", bondCount);
        row.put("spread_10y_1y_bp", spread(bonds[2], bonds[0]));
        row.put("spread_5y_1y_bp", spread(bonds[1], bonds[0]));
        row.put("spread_30y_10y_bp", spread(bonds[3], bonds[2]));
        row.put("risk_appetite_20", appetite(equities[0], equities[2], h));
        matrix(equities, day, row, h);
        if (marketIndicator != null) addTurnover(marketIndicator, row, h);
        else if (legacyTurnover != null) addTurnover(legacyTurnover, row, h);
        h.lastDay = day;
        return row;
    }

    private static Double spread(BigDecimal longer, BigDecimal shorter) {
        return longer == null || shorter == null ? null : longer.subtract(shorter).movePointRight(2).doubleValue();
    }

    private static Double appetite(Double large, Double small, History h) {
        if (large == null || small == null) return null;
        int slot = 2 * (h.pairCount++ % 21);
        h.pairs[slot] = large;
        h.pairs[slot + 1] = small;
        if (h.pairCount < 21 || Arrays.stream(h.pairs).anyMatch(p -> p <= 0)) return null;
        int start = 2 * (h.pairCount % 21);
        return small / h.pairs[start + 1] - large / h.pairs[start];
    }

    private static void addTurnover(Observation indicator, Map<String, Object> row, History h) {
        addTurnover(indicator.batch_id, indicator.value, indicator.source_file_id, indicator.source_row,
                indicator.source_column, indicator.source_sheet, row, h);
    }

    private static void addTurnover(Observation.Turnover t, Map<String, Object> row, History h) {
        addTurnover(t.batch_id, t.trillion, t.source_file_id, t.source_row, t.source_column, t.source_sheet, row, h);
    }

    private static void addTurnover(String batch, String value, String sourceFile, long sourceRow,
            String sourceColumn, String sourceSheet, Map<String, Object> row, History h) {
        Observation.require(h.turnoverBatch == null || h.turnoverBatch.equals(batch), "Turnover batch changed");
        h.turnoverBatch = batch;
        double amount = Double.parseDouble(value);
        double prior = Arrays.stream(h.turnover).average().orElseThrow();
        row.put("turnover_trillion", amount);
        row.put("liquidity_samples", Math.min(20, h.turnoverCount));
        row.put("liquidity_20", h.turnoverCount >= 20 && prior > 0 ? amount / prior - 1 : null);
        row.put("turnover_batch_id", batch);
        row.put("turnover_source_file_id", sourceFile);
        row.put("turnover_source_row", sourceRow);
        row.put("turnover_source_column", sourceColumn);
        row.put("turnover_source_sheet", sourceSheet);
        h.turnover[h.turnoverCount++ % 20] = amount;
    }

    private static void matrix(Double[] prices, String day, Map<String, Object> row, History h) {
        boolean aligned = h.previousDays[0] != null;
        for (int i = 0; i < 4; i++) {
            aligned &= prices[i] != null && prices[i] > 0 && h.previous[i] > 0
                    && java.util.Objects.equals(h.previousDays[i], h.previousDays[0]);
        }
        for (int i = 0; i < 4; i++) {
            if (prices[i] == null) continue;
            if (aligned) h.returns[(h.returnCount % 60) * 4 + i] = prices[i] / h.previous[i] - 1;
            h.previousDays[i] = day;
            h.previous[i] = prices[i];
        }
        if (aligned) h.returnCount++;
        row.put("aligned", aligned);
        row.put("sample_count", Math.min(60, h.returnCount));
        var cov = new Double[16];
        var corr = new Double[16];
        row.put("covariance_60", cov);
        row.put("correlation_60", corr);
        if (!aligned || h.returnCount < 60) return;

        var means = new double[4];
        var variable = new boolean[4];
        for (int i = 0; i < h.returns.length; i++) {
            means[i % 4] += h.returns[i] / 60;
            variable[i % 4] |= h.returns[i] != h.returns[i % 4];
        }
        for (int a = 0; a < 4; a++) for (int b = a; b < 4; b++) {
            double sum = 0;
            if (variable[a] && variable[b]) {
                for (int j = 0; j < h.returns.length; j += 4) {
                    sum += (h.returns[j + a] - means[a]) * (h.returns[j + b] - means[b]);
                }
            }
            cov[4 * a + b] = cov[4 * b + a] = sum / 59;
        }
        double total = 0;
        int defined = 0;
        for (int a = 0; a < 4; a++) for (int b = a; b < 4; b++) {
            double scale = Math.sqrt(cov[5 * a] * cov[5 * b]);
            if (scale == 0) continue;
            double r = Math.min(1, Math.max(-1, cov[4 * a + b] / scale));
            corr[4 * a + b] = corr[4 * b + a] = r;
            if (a != b) { total += r; defined++; }
        }
        row.put("mean_correlation_60", defined == 6 ? total / 6 : null);
    }
}
