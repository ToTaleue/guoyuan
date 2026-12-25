package org.guoyuan.features;

import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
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
    void breadthRequiresFourValidAlignedReturnsAndNoDefensiveVotes() {
        var group = ((ObjectNode) day()).put("aligned", true).put("sample_count", 60)
                .put("mean_correlation_60", .70).put("risk_appetite_20", 0);
        var quotes = List.of(quote("A",-1,2), quote("B",-1,1), quote("C",-1,1), quote("D",-1,1));
        for (var q : quotes) ((ObjectNode) q).put("equity_inputs", true)
                .put("window_status", "ok").put("momentum_20", .01).put("rsi_14", 51.);
        ((ObjectNode) quotes.getLast()).put("momentum_20", 0).put("rsi_14", 50.);
        EquityVotes.attach(List.of(group), quotes);
        var vote = group.get("equity_votes");
        assertEquals(3, vote.get("strong_rsi_count").asInt());
        assertEquals(3, vote.get("positive_momentum_count").asInt());
        assertEquals("震荡／分化", vote.get("model_label").asString());
        assertEquals("偏多", vote.get("context_label").asString());
        assertEquals("risk_on", vote.get("context_reason").asString());
        group.put("risk_appetite_20", -.01);
        EquityVotes.attach(List.of(group), quotes);
        assertEquals("unchanged", group.get("equity_votes").get("context_reason").asString());
        ((ObjectNode) quotes.get(1)).put("state", 2);
        EquityVotes.attach(List.of(group), quotes);
        assertEquals("two_votes", group.get("equity_votes").get("context_reason").asString());
        ((ObjectNode) quotes.get(2)).put("state", 0);
        EquityVotes.attach(List.of(group), quotes);
        assertEquals("震荡／分化", group.get("equity_votes").get("context_label").asString());
        group.put("aligned", false);
        EquityVotes.attach(List.of(group), quotes);
        assertTrue(group.get("equity_votes").get("strong_rsi_count").isNull());
        assertEquals("incomplete", group.get("equity_votes").get("context_reason").asString());
    }

    @Test
    void distinguishesModelAndReferenceAndPreservesOrder() {
        var group = day();
        EquityVotes.attach(List.of(group), List.of(quote("B",1,0), quote("A",0,2),
                quote("C",1,0), quote("D",1,0)));
        var comparison = group.required("equity_votes");
        assertEquals("偏多", comparison.required("reference_label").asString());
        assertEquals("偏空", comparison.required("model_label").asString());
        assertFalse(comparison.has("context_label"));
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
