package org.guoyuan.features;

import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class EquityVotesTest {
    private final ObjectMapper json = new ObjectMapper();

    JsonNode day() {
        return json.readTree("""
            {"trade_date":"2026-04-30","equity_codes":["A","B","C","D"]}
            """);
    }

    JsonNode quote(String code, int dif, int state) {
        return json.readTree("""
            {"wind_code":"%s","trade_date":"2026-04-30","value":"101","ema_50":100,"macd_dif":%d,
             "feature_version":"base","indicator_version":"ind","model_version":"mod","simulated":false,
             "state":%d,"state_name":"test"}
            """.formatted(code, dif, state));
    }

    @Test
    void distinguishesModelAndReferenceAndPreservesOrder() {
        var group = day();
        EquityVotes.attach(List.of(group), List.of(quote("B",1,0), quote("A",0,2),
                quote("C",1,0), quote("D",1,0)));
        var comparison = group.required("equity_votes");
        assertEquals("偏多", comparison.required("reference_label").asString());
        assertEquals("偏空", comparison.required("model_label").asString());
        assertEquals(0, comparison.get("members").get(0).get("reference_vote").asInt());
    }

    @Test
    void threeFavorableVotesDoNotFillInAGapOrBorrowADifferentDate() {
        var group = day();
        var old = quote("D", 1, 2);
        ((tools.jackson.databind.node.ObjectNode) old).put("trade_date", "2026-04-29");
        EquityVotes.attach(List.of(group), List.of(quote("A",1,2), quote("B",1,2), quote("C",1,2), old));
        var comparison = group.required("equity_votes");
        assertTrue(comparison.required("model_label").isNull());
        assertTrue(comparison.required("reference_label").isNull());
        assertTrue(comparison.get("members").get(3).get("state").isNull());
        assertThrows(IllegalStateException.class, () -> EquityVotes.attach(List.of(day()), List.of(old, old)));
    }
}
