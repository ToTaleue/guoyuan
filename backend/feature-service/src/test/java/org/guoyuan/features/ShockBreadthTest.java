package org.guoyuan.features;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class ShockBreadthTest {
    private final ObjectMapper json = new ObjectMapper();
    private final LocalDate first = LocalDate.of(2025, 4, 3);
    private final List<JsonNode> rows = new ArrayList<>();

    private MarketDirectory.Snapshot market() {
        var summary = json.createObjectNode().put("batchId", "a".repeat(64));
        var assets = summary.putArray("assets");
        for (int i = 1; i <= 24; i++) {
            assets.addObject().putObject("asset").put("assetId", Integer.toString(i)).put("windCode", "X" + i)
                    .put("measure", i > 16 ? "yield" : "close").put("unit", i > 16 ? "percent" : "index_points")
                    .put("assetClass", "market" + (i - 1) / 8);
        }
        return MarketDirectory.parse(summary);
    }

    private void day(int offset, int active, int... ids) {
        var hits = java.util.Arrays.stream(ids).boxed().toList();
        for (int i = 1; i <= active; i++) {
            double threshold = i > 16 ? 6.5 : 0.03;
            rows.add(json.createObjectNode().put("wind_code", "X" + i).put("measure", i > 16 ? "yield" : "close")
                    .put("trade_date", first.plusDays(offset).toString()).put("model_version", "b".repeat(64))
                    .put("movement", hits.contains(i) ? -threshold : 0.0).put("volatility_95", threshold));
        }
    }

    @Test void identifiesJointShocksWithPriorContextWithoutReturningWarmupDays() {
        for (int i = -5; i < 0; i++) day(i, 20);
        day(0, 24, 1, 2, 9, 10, 17, 18);
        for (int i = 1; i <= 6; i++) day(i, 19, 1, 2, 9, 10, 17, 18);
        day(7, 24, 1, 2, 9, 10, 17, 18);
        for (int i = 8; i <= 12; i++) day(i, 20);
        day(13, 24, 1, 2, 9, 10, 17, 18);
        var result = ShockBreadth.summarize(market(), rows, first);
        assertFalse(result.notificationsEnabled());
        assertEquals(14, result.days().size());
        var start = result.days().getFirst();
        assertEquals(first, start.tradeDate());
        assertTrue(start.systemic());
        assertTrue(start.burst());
        assertEquals(6, start.shocks());
        var yieldHit = start.groups().getLast().hits().getFirst();
        assertEquals("17", yieldHit.assetId());
        assertEquals(-6.5, yieldHit.change());
        assertEquals(6.5, yieldHit.threshold());
        assertNull(result.days().get(1).systemic());
        assertNull(result.days().get(1).burst());
        assertFalse(result.days().get(7).burst());
        assertTrue(result.days().getLast().burst());
    }

    @Test void requiresBothBreadthAndClassConcentrationAndKeepsUnknownHistoryDistinct() {
        day(0, 24, 1, 2, 9, 10, 17, 18);
        day(1, 24, 1, 2, 3, 4, 9, 17);
        day(2, 24, 1, 2, 9, 10, 17);
        var days = ShockBreadth.summarize(market(), rows, first).days();
        assertNull(days.getFirst().burst());
        assertFalse(days.get(1).systemic());
        assertFalse(days.get(2).systemic());
        assertTrue(ShockBreadth.summarize(market(), List.of(), first).days().isEmpty());
    }

    @Test void rejectsDuplicateOrUnmappedObservationsAndInvalidScales() {
        day(0, 1, 1);
        rows.add(rows.getFirst());
        assertThrows(IllegalStateException.class, () -> ShockBreadth.summarize(market(), rows, first));
        rows.removeLast();
        var row = (tools.jackson.databind.node.ObjectNode) rows.getFirst();
        row.put("volatility_95", 0.);
        assertThrows(IllegalStateException.class, () -> ShockBreadth.summarize(market(), rows, first));
        row.put("wind_code", "UNKNOWN").put("volatility_95", 1.);
        assertThrows(IllegalStateException.class, () -> ShockBreadth.summarize(market(), rows, first));
    }
}
