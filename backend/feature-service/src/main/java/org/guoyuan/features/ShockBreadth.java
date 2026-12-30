package org.guoyuan.features;

import java.time.LocalDate;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;

/** Same-session review only. No alert ledger, future outcomes or fitted weights. */
final class ShockBreadth {
    static final int MIN_ASSETS = 20;
    static final int LOOKBACK = 5;

    record Report(String batchId, String version, boolean notificationsEnabled, List<Day> days) {}
    record Day(LocalDate tradeDate, int active, int shocks, Boolean systemic, Boolean burst, List<Group> groups) {}
    record Group(String assetClass, int active, boolean concentrated, List<Hit> hits) {}
    record Hit(String assetId, String windCode, String measure, double change, double threshold, String modelVersion) {}

    private static class Sector {
        int active;
        final List<Hit> hits = new ArrayList<>();

        Group finish(String assetClass) {
            hits.sort(Comparator.comparingDouble((Hit h) -> -Math.abs(h.change()) / h.threshold())
                    .thenComparing(Hit::windCode));
            return new Group(assetClass, active, hits.size() >= 2 && 4 * hits.size() >= active, hits);
        }
    }

    static Report summarize(MarketDirectory.Snapshot market, List<JsonNode> rows, LocalDate from) {
        var byDay = new TreeMap<LocalDate, List<JsonNode>>();
        for (var row : rows) {
            var date = LocalDate.parse(row.required("trade_date").asString());
            byDay.computeIfAbsent(date, ignored -> new ArrayList<>()).add(row);
        }
        var days = new ArrayList<Day>();
        var prior = new ArrayDeque<Boolean>();
        byDay.forEach((date, points) -> {
            var sectors = new TreeMap<String, Sector>();
            var seen = new HashSet<String>();
            for (var r : points) {
                var asset = market.verify(r.required("wind_code").asString(), r.required("measure").asString(), null);
                if (asset.assetClass().isBlank() || !seen.add(asset.id()))
                    throw new IllegalStateException("Missing class or duplicate asset on " + date);
                double change = r.required("movement").asDouble();
                double threshold = r.required("volatility_95").asDouble();
                if (!Double.isFinite(change) || !Double.isFinite(threshold) || threshold <= 0)
                    throw new IllegalStateException("Invalid frozen observation");
                var sector = sectors.computeIfAbsent(asset.assetClass(), ignored -> new Sector());
                sector.active++;
                if (Math.abs(change) >= threshold)
                    sector.hits.add(new Hit(asset.id(), asset.code(), asset.measure(), change, threshold,
                            r.required("model_version").asString()));
            }
            var groups = sectors.entrySet().stream().map(e -> e.getValue().finish(e.getKey())).toList();
            int shocks = groups.stream().mapToInt(g -> g.hits().size()).sum();
            Boolean systemic = null;
            Boolean burst = null;
            if (points.size() >= MIN_ASSETS) {
                systemic = 4 * shocks >= points.size() && groups.stream().filter(Group::concentrated).count() >= 3;
                if (!systemic || prior.contains(true)) burst = false;
                else if (prior.size() == LOOKBACK) burst = true;
                prior.addLast(systemic);
                if (prior.size() > LOOKBACK) prior.removeFirst();
            }
            if (!date.isBefore(from)) days.add(new Day(date, points.size(), shocks, systemic, burst, groups));
        });
        return new Report(market.batchId(), "cross-shock-v1", false, days);
    }

    private ShockBreadth() {}
}
