package org.guoyuan.alerts;

import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

class ScoreTest {
    private final ObjectMapper json = new ObjectMapper();
    private final OnsetModel onset = new OnsetModel(new double[OnsetModel.WIDTH], .065, 3, 5);

    private ObjectNode row(double shock) {
        return json.createObjectNode().put("wind_code", "A").put("measure", "close")
                .put("trade_date", "2026-03-03").put("score", .15).put("watch", false)
                .put("onset_score", .065).put("onset_alert", false).put("onset_ready", true)
                .put("onset_remaining", 2).put("shock", shock);
    }

    @Test void quietLowSubsetRequiresEveryChangeBelowTheGate() {
        var current = row(.8);
        var prior = row(.9);
        List<JsonNode> rows = List.of(current, prior, row(0), row(.7));
        var score = Ledger.score(rows, onset, 1.);
        assertTrue(score.lowOnset());
        assertTrue(score.calmLowOnset());
        assertFalse(score.watch());
        assertFalse(score.onsetAlert());
        assertFalse(Ledger.score(rows.subList(0, 3), onset, 1.).calmLowOnset());
        prior.put("shock", 1.);
        assertTrue(Ledger.score(rows, onset, 1.).lowOnset());
        assertFalse(Ledger.score(rows, onset, 1.).calmLowOnset());
        prior.remove("shock");
        assertFalse(Ledger.score(rows, onset, 1.).calmLowOnset());
        current.put("onset_score", .0651);
        assertFalse(Ledger.score(rows, onset, 1.).lowOnset());
        current.putNull("onset_score");
        assertFalse(Ledger.score(rows, onset, 1.).lowOnset());
        current.put("onset_score", .001).put("onset_ready", false);
        assertFalse(Ledger.score(rows, onset, 1.).lowOnset());
    }

    @Test void earlierProfilesDoNotExposeReviewFlags() {
        var current = row(.5);
        current.remove("onset_score");
        current.remove("onset_alert");
        JsonNode score = json.valueToTree(Ledger.score(List.of(current), null, 1.));
        assertFalse(score.has("lowOnset"));
        assertFalse(score.has("calmLowOnset"));
        assertFalse(score.has("onsetScore"));
    }
}
