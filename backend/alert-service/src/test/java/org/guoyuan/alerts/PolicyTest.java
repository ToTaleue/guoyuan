package org.guoyuan.alerts;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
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

    private Policy frozen(Path root, String design, double[] weights) throws Exception {
        var rule = json.createObjectNode().put("version", Policy.VERSION).put("train_end", "2023-12-31")
                .put("validation_end", "2024-12-31").put("watch", .24);
        if (design != null) rule.put("design", design);
        rule.set("features", json.valueToTree(Policy.FIELDS));
        rule.set("coefficients", json.valueToTree(weights));
        rule.putObject("profiles").putObject("balanced").put("gate", 1.5).put("cutoff", .5);
        byte[] bytes = json.writeValueAsBytes(rule);
        Files.write(root.resolve("rule.json"), bytes);
        Files.writeString(root.resolve("rule.sha256"), Policy.sha(bytes));
        return Policy.load(json, "balanced", false, root);
    }

    private Policy reminders(Path root, double threshold, double gap) throws Exception {
        var source = frozen(root, null, new double[11]);
        var rule = (ObjectNode) json.readTree(source.source());
        var setting = rule.putObject("persistence").put("threshold", threshold);
        if (gap == Math.floor(gap)) setting.put("gap", (long) gap);
        else setting.put("gap", gap);
        byte[] bytes = json.writeValueAsBytes(rule);
        Files.write(root.resolve("rule.json"), bytes);
        Files.writeString(root.resolve("rule.sha256"), Policy.sha(bytes));
        return Policy.load(json, "persistent", false, root);
    }

    private Decision historical(Policy policy, double vol, Double previous) {
        var row = (ObjectNode) json.readTree(record(vol, 0, previous, 0));
        row.put("simulated", false).put("train_end", "2023-12-31").put("model_version", "c".repeat(64));
        return Decision.evaluate(row.toString(), policy, json);
    }

    @Test void persistentUsesFrozenSettingAndDistinctVersion(@TempDir Path root) throws Exception {
        frozen(root, null, new double[11]);
        assertThrows(IllegalArgumentException.class, () -> Policy.load(json,"persistent",false,root));
        assertThrows(IllegalArgumentException.class, () -> example("persistent"));
        for (double gap : new double[]{1, 2.5, 21, 4294967299L})
            assertThrows(IllegalArgumentException.class, () -> reminders(root, .5, gap));
        for (double threshold : new double[]{0, 1, -1})
            assertThrows(IllegalArgumentException.class, () -> reminders(root, threshold, 3));
        var policy = reminders(root, .5, 3);
        var balanced = Policy.load(json,"balanced",false,root);
        assertNull(balanced.persistence());
        assertEquals(balanced.gate(), policy.gate());
        assertNotEquals(balanced.version(), policy.version());
        assertNotEquals(historical(policy, 1.1, .9).eventId(), historical(balanced, 1.1, .9).eventId());
    }

    @Test void remindersRespectGapsAndDoNotSuppressPrimaryOrDuplicateIt(@TempDir Path root) throws Exception {
        var policy = reminders(root, .5, 3);
        var steady = historical(policy, .8, .8);
        var first = steady.withReminder(policy, 0, json);
        assertEquals(2, first.remaining());
        assertNotNull(first.decision().eventId());
        assertTrue(json.readTree(first.decision().payload()).required("persistent_reminder").asBoolean());
        assertEquals(first, steady.withReminder(policy, 0, json));
        var next = steady.withReminder(policy, first.remaining(), json);
        var third = steady.withReminder(policy, next.remaining(), json);
        assertNull(next.decision().eventId());
        assertNull(third.decision().eventId());
        assertEquals(0, third.remaining());
        var primary = historical(policy, 1.1, .9);
        var triggered = primary.withReminder(policy, 2, json);
        assertEquals(primary.eventId(), triggered.decision().eventId());
        assertFalse(json.readTree(triggered.decision().payload()).required("persistent_reminder").asBoolean());
        assertEquals(2, triggered.remaining());
        var reset = historical(policy, .8, null).withReminder(policy, 2, json);
        assertNull(reset.decision().eventId());
        assertEquals(0, reset.remaining());
        assertThrows(IllegalArgumentException.class, () -> steady.withReminder(policy, 3, json));
        var tooHigh = reminders(root, .51, 3);
        assertNull(historical(tooHigh, .8, .8).withReminder(tooHigh, 0, json).decision().eventId());
    }

    @Test
    void excessDesignKeepsBaseTermsAndAddsUncappedMagnitudesInOrder(@TempDir Path root) throws Exception {
        double[] base = {-2, .4, 0, 0, 0, 0, 0, 0, 0, 0, .2};
        double[] x = {20, .25, 1, 1.5, 2, 3, 4, 0, 0, 1};
        var legacy = frozen(root, null, base);
        double z = -2 + .4 * Math.log(11) + .2;
        assertEquals(1 / (1 + Math.exp(-z)), legacy.score(x), 1e-14);
        assertEquals(legacy.score(x), frozen(root, "base", base).score(x));
        double[] weights = java.util.Arrays.copyOf(base, 18);
        for (int i = 0; i < 7; i++) weights[11+i] = .1 * (i+1);
        var enhanced = frozen(root, "excess-v1", weights);
        z += .1 * Math.log(20) + .4 * Math.log(1.5) + .5 * Math.log(2)
                + .6 * Math.log(3) + .7 * Math.log(4);
        assertEquals(1 / (1 + Math.exp(-z)), enhanced.score(x), 1e-14);
        assertNotEquals(legacy.version(), enhanced.version());
        assertThrows(IllegalArgumentException.class, () -> enhanced.score(new double[17]));
    }

    @Test
    void rejectUnknownDesignAndMismatchedCoefficients(@TempDir Path root) {
        assertThrows(IllegalArgumentException.class, () -> frozen(root, "unknown", new double[11]));
        assertThrows(IllegalArgumentException.class, () -> frozen(root, "excess-v1", new double[11]));
        assertThrows(IllegalArgumentException.class, () -> frozen(root, "base", new double[18]));
        assertThrows(IllegalArgumentException.class, () -> frozen(root, null, new double[18]));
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

    @Test void watchEntryDoesNotGenerateNotificationsAlone() throws Exception {
        var policy = example("balanced");
        var next = Decision.evaluate(record(.8, .8, .1, .0), policy, json);
        var row = json.readTree(next.payload());
        assertTrue(row.required("watch_entry").asBoolean());
        assertTrue(row.required("watch").asBoolean());
        assertNull(next.eventId());
        for (String unchanged : new String[]{record(.8, .8, .8, .8), record(.8, .8, null, .0)}) {
            var replay = Decision.evaluate(unchanged, policy, json);
            assertFalse(json.readTree(replay.payload()).required("watch_entry").asBoolean());
        }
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
