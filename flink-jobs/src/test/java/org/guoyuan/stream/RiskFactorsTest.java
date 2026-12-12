package org.guoyuan.stream;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Map;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class RiskFactorsTest {
    @Test
    void usesOnlyTwentyCausalChangesAndKeepsYieldInBp() throws Exception {
        var changes = new ArrayList<>(Collections.nCopies(20, 0.));
        changes.set(19, -2.);
        double[] x = RiskFactors.vector(changes, false, 2.);
        assertArrayEquals(new double[]{1/Math.sqrt(20), 1/Math.sqrt(10), 1/Math.sqrt(5),
                1/Math.sqrt(3), 1., .2, .05, 1., .2, 0.}, x, 1e-12);
        double[] rates = RiskFactors.vector(changes, true, 2.);
        assertEquals(0., rates[7]);
        assertEquals(0., rates[8]);
        assertEquals(1., rates[9]);
        assertEquals(x[0], rates[0]);
        var msg = Observation.JSON.readTree(RiskFactors.message(Map.of("trade_date","2026-01-02"),
                rates, null, 2., "2023-12-31"));
        assertEquals(10, msg.path("factors").size());
        assertTrue(msg.path("prior").isNull());
        assertFalse(msg.has("outcome"));
        assertFalse(msg.has("score"));
    }

    @Test
    void cannotScoreBadWindowOrScale() {
        var shortWindow = Collections.nCopies(19, 0.);
        assertThrows(IllegalArgumentException.class, () -> RiskFactors.vector(shortWindow, false, 2.));
        var ok = Collections.nCopies(20, 1.);
        assertThrows(IllegalArgumentException.class, () -> RiskFactors.vector(ok, false, 0.));
        assertThrows(IllegalArgumentException.class, () -> RiskFactors.vector(ok, false, Double.NaN));
    }
}
