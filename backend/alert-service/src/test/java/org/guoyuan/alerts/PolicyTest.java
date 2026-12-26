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
        var first = steady.withReminder(policy, Decision.Timing.EMPTY, json);
        assertEquals(2, first.timing().remaining());
        assertNotNull(first.decision().eventId());
        assertTrue(json.readTree(first.decision().payload()).required("persistent_reminder").asBoolean());
        assertEquals(first, steady.withReminder(policy, Decision.Timing.EMPTY, json));
        var next = steady.withReminder(policy, first.timing(), json);
        var third = steady.withReminder(policy, next.timing(), json);
        assertNull(next.decision().eventId());
        assertNull(third.decision().eventId());
        assertEquals(0, third.timing().remaining());
        var primary = historical(policy, 1.1, .9);
        var triggered = primary.withReminder(policy, first.timing(), json);
        assertEquals(primary.eventId(), triggered.decision().eventId());
        assertFalse(json.readTree(triggered.decision().payload()).required("persistent_reminder").asBoolean());
        assertEquals(2, triggered.timing().remaining());
        var reset = historical(policy, .8, null).withReminder(policy, first.timing(), json);
        assertNull(reset.decision().eventId());
        assertEquals(0, reset.timing().remaining());
        assertThrows(IllegalArgumentException.class, () -> steady.withReminder(policy, new Decision.Timing(3,0,0), json));
        var tooHigh = reminders(root, .51, 3);
        assertNull(historical(tooHigh, .8, .8).withReminder(tooHigh, Decision.Timing.EMPTY, json).decision().eventId());
    }

    private Policy discovery(Path root, double threshold, double reminder) throws Exception {
        var doc = (ObjectNode) json.readTree(frozen(root, "excess-v1", new double[18]).source());
        doc.putObject("persistence").put("threshold", reminder).put("gap", 3);
        doc.putObject("onset").put("version", OnsetModel.VERSION).put("threshold", threshold)
                .put("quiet", 3).put("gap", 5).set("coefficients", json.valueToTree(new double[59]));
        byte[] bytes = json.writeValueAsBytes(doc);
        Files.write(root.resolve("rule.json"), bytes);
        Files.writeString(root.resolve("rule.sha256"), Policy.sha(bytes));
        return Policy.load(json, "discovery", false, root);
    }

    @Test void onsetRequiresBothFrozenRulesAndValidParameters(@TempDir Path root) throws Exception {
        reminders(root, .5, 3);
        assertThrows(IllegalArgumentException.class, () -> Policy.load(json, "discovery", false, root));
        assertThrows(IllegalArgumentException.class, () -> example("discovery"));
        var rule = discovery(root, .065, .51);
        var original = Policy.load(json, "persistent", false, root);
        assertNull(original.onset());
        assertNotEquals(original.version(), rule.version());
        var node = (ObjectNode) json.readTree(rule.source()).required("onset");
        assertEquals(3, OnsetModel.load(node).quiet());
        assertThrows(IllegalArgumentException.class, () -> OnsetModel.load(node.deepCopy().put("version","v2")));
        assertThrows(IllegalArgumentException.class, () -> OnsetModel.load(node.deepCopy().put("quiet", 2.5)));
        assertThrows(IllegalArgumentException.class, () -> OnsetModel.load(node.deepCopy().put("gap", 4)));
        assertThrows(IllegalArgumentException.class, () -> OnsetModel.load(node.deepCopy().put("threshold", 0)));
        node.set("coefficients", json.valueToTree(new double[58]));
        assertThrows(IllegalArgumentException.class, () -> OnsetModel.load(node));
    }

    @Test void onsetWarmsUpRestoresAndDoesNotDelayOriginalSignals(@TempDir Path root) throws Exception {
        var rule = discovery(root, .065, .51);
        var steady = historical(rule, .8, .8);
        var state = Decision.Timing.EMPTY;
        for (int i=0; i<9; i++) {
            var step = steady.withReminder(rule, state, json);
            var row = json.readTree(step.decision().payload());
            assertEquals(i == 3 || i == 8, step.decision().eventId() != null);
            assertEquals(i == 3 || i == 8, row.required("onset_alert").asBoolean());
            assertFalse(row.required("persistent_reminder").asBoolean());
            assertEquals(0, step.timing().remaining());
            state = Decision.Timing.read(row, rule);
            assertEquals(step.timing(), state);
        }
        assertEquals(4, state.onsetRemaining());
        var primary = historical(rule, 1.1, .9).withReminder(rule, state, json);
        assertNotNull(primary.decision().eventId());
        assertFalse(json.readTree(primary.decision().payload()).required("onset_alert").asBoolean());
        assertEquals(new Decision.Timing(2,0,3), primary.timing());
        var reset = historical(rule, .8, null).withReminder(rule, state, json);
        assertNull(reset.decision().eventId());
        assertTrue(json.readTree(reset.decision().payload()).required("onset_score").isNull());
        assertEquals(new Decision.Timing(0,1,0), reset.timing());
        var bad = (ObjectNode) json.readTree(primary.decision().payload());
        bad.put("onset_remaining", 5);
        assertThrows(IllegalArgumentException.class, () -> Decision.Timing.read(bad, rule));
    }

    @Test void simultaneousReminderWinsAndExactOnsetThresholdDoesNotFire(@TempDir Path root) throws Exception {
        var state = new Decision.Timing(0,3,0);
        var tie = discovery(root, .5, .51);
        assertNull(historical(tie, .8, .8).withReminder(tie, state, json).decision().eventId());
        var active = discovery(root, .065, .5);
        var step = historical(active, .8, .8).withReminder(active, state, json);
        var alert = json.readTree(step.decision().payload());
        assertFalse(alert.required("onset_alert").asBoolean());
        assertTrue(alert.required("persistent_reminder").asBoolean());
        assertEquals(new Decision.Timing(2,0,0), step.timing());
    }

    @Test void onsetScoreUsesPreviousDeltasRatiosAndMeasure() {
        double[] w = new double[59];
        w[0] = -.5; w[11] = .3; w[18] = 1; w[27] = 2; w[36] = -1; w[43] = .5; w[50] = 1;
        var model = new OnsetModel(w, .065, 3, 5);
        var now = values(2., 0.);
        var prior = values(3., 0.);
        now[9] = prior[9] = 1;
        double z = -.5 + .3*Math.log(2.) + Math.log(4./3) + 1.5*Math.log(2.125/1.125) + Math.log(3.);
        assertEquals(Policy.sigmoid(z), model.score(now, prior), 1e-14);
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
