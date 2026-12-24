package org.guoyuan.alerts;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class PolicyTest {
    private final ObjectMapper json = new ObjectMapper();

    private String record(double vol, double dailyShock, Double previousVol, double previousShock) {
        var row = json.createObjectNode().put("batch_id","a".repeat(64)).put("wind_code","EXAMPLE.1")
                .put("display_name","example").put("trade_date","2026-03-03").put("measure","close")
                .put("unit","index_points").put("feature_version","guoyuan-daily-v1")
                .put("model_version","example-momentum-v1").put("source_file_id","b".repeat(64))
                .put("source_line",2).putNull("available_at").put("simulated",true)
                .put("volatility_20",vol).put("volatility_95",1.).put("change_unit","ratio")
                .put("state",1).put("state_name","neutral").put("kafka_partition",0).put("kafka_offset",23)
                .put("risk_version",Policy.VERSION);
        row.set("factors",json.valueToTree(values(vol,dailyShock)));
        if (previousVol==null) row.putNull("prior");
        else row.set("prior",json.valueToTree(values(previousVol,previousShock)));
        return json.writeValueAsString(row);
    }

    private double[] values(double vol, double shock) {
        return new double[]{vol,1,1,1,shock,1,1,0,0,0};
    }

    private Policy example(String profile) throws Exception {
        return Policy.load(json,profile,true,Path.of("."));
    }

    @Test
    void baselineAndNewShockBecomeOneStableEvent() throws Exception {
        var rule = example("balanced");
        String line = record(1.1,2.,1.,.2);
        var result = Decision.evaluate(line,rule,json);
        var row = json.readTree(result.payload());
        assertTrue(row.get("crossing").asBoolean());
        assertTrue(row.get("new_shock").asBoolean());
        assertEquals(64,result.eventId().length());
        assertEquals(result,Decision.evaluate(line,rule,json));
        assertNotEquals(result.eventId(), Decision.evaluate(line,example("precise"),json).eventId());
        assertNull(Decision.evaluate(record(1.1,2.,1.2,2.),rule,json).eventId());
        assertNull(Decision.evaluate(record(1.2,2.,null,0.),rule,json).eventId());
    }

    @Test
    void noCrossingAtEqualityAndNoLookAhead() throws Exception {
        var rule = example("balanced");
        assertNull(Decision.evaluate(record(1,0,.9,0.),rule,json).eventId());
        var x = Decision.evaluate(record(.9,1.8,.8,.1),rule,json);
        assertNotNull(x.eventId());
        assertFalse(json.readTree(x.payload()).get("crossing").asBoolean());
        assertFalse(x.payload().contains("outcome"));
        assertTrue(rule.score(values(.2,.3)) < rule.score(values(.2,3.)));
    }

    @Test
    void disabledOrMissingRuleDoesNotUseExample(@TempDir Path root) throws Exception {
        assertEquals("no_rule",Policy.load(json,"balanced",false,root).disabled());
        assertEquals("off",Policy.load(json,"off",true,root).disabled());
        assertThrows(IllegalArgumentException.class, () -> example("invalid"));
        var source = example("balanced");
        Files.writeString(root.resolve("rule.json"),source.source());
        Files.writeString(root.resolve("rule.sha256"),"bad");
        assertThrows(IllegalArgumentException.class, () -> Policy.load(json,"balanced",false,root));
        Files.writeString(root.resolve("rule.sha256"),source.checksum());
        assertThrows(IllegalArgumentException.class, () -> Policy.load(json,"balanced",false,root));
    }

    @Test
    void rejectBadSchemaAndMixedUnits() throws Exception {
        var rule = example("balanced");
        String line = record(1.1,2.,1.,.2);
        for (String bad : new String[]{line.replace("close","yield"), line.replace("volatility-risk-v1","v2"),
                line.replace("guoyuan-daily-v1","v2"),line.replace("EXAMPLE.1","X|Y"),
                line.replace("\"simulated\":true","\"simulated\":false")}) {
            assertThrows(IllegalArgumentException.class, () -> Decision.evaluate(bad,rule,json));
        }
        assertThrows(IllegalArgumentException.class, () -> Policy.vector(json.readTree("[1]"),2,true));
        assertThrows(IllegalArgumentException.class, () -> Policy.vector(json.readTree("[-1]"),1,true));
        assertThrows(IllegalArgumentException.class, () -> Policy.number(json.readTree("null")));
    }
}
