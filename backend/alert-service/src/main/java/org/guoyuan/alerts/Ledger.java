package org.guoyuan.alerts;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** A feature and its optional outbox entry commit in the same transaction, before the consumer offset. */
@Component
class Ledger {
    record Pending(String eventId, String payload) {}
    record Stats(long decisions, long events, long pending) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Score(String code, String measure, String day, double score, boolean watch, boolean watchEntry,
                 Boolean onsetAlert, Double onsetScore, Boolean lowOnset, Boolean calmLowOnset) {}
    record History(List<JsonNode> latest, List<JsonNode> events, List<JsonNode> recent, List<Score> overview) {}

    private final JdbcTemplate db;
    private final TransactionTemplate transaction;
    private final Policy rule;
    private final ObjectMapper json;
    private final boolean roundsEnabled = Boolean.parseBoolean(System.getenv("GUOYUAN_REPLAY_ROUNDS_ENABLED"));
    private volatile long round;

    boolean roundsEnabled() { return roundsEnabled; }
    long round() { return round; }
    synchronized void advanceRound(long next) { round = Math.max(round, next); }

    void initializeRounds() {
        if (!roundsEnabled) return;
        if (!hasRound("risk_daily")) db.execute("""
                ALTER TABLE risk_daily ADD COLUMN replay_round BIGINT NOT NULL DEFAULT 0,
                  DROP PRIMARY KEY, ADD PRIMARY KEY (rule_version,batch_id,wind_code,measure,trade_date,replay_round)
                """);
        if (!hasRound("alert_event")) db.execute("""
                ALTER TABLE alert_event ADD COLUMN replay_round BIGINT NOT NULL DEFAULT 0,
                  ADD INDEX replay_history (rule_version,replay_round,trade_date,published_at)
                """);
    }

    private boolean hasRound(String table) {
        return db.queryForObject("""
                SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE()
                    AND table_name=? AND column_name='replay_round'
                """, Integer.class, table) > 0;
    }

    private String filter(long selected) {
        return roundsEnabled ? " AND replay_round=" + selected : "";
    }


    Ledger(JdbcTemplate db, TransactionTemplate transaction, Policy rule, ObjectMapper json) {
        this.db = db;
        this.transaction = transaction;
        this.rule = rule;
        this.json = json;
    }

    void register() {
        transaction.executeWithoutResult(status -> {
            db.update("""
                    INSERT INTO alert_rule (rule_version, checksum, profile, definition) VALUES (?, ?, ?, ?)
                    ON DUPLICATE KEY UPDATE rule_version = rule_version
                    """, rule.version(), rule.checksum(), rule.profile(), rule.source());
        });
    }

    void save(List<Decision> rows) {
        if (rows.isEmpty()) return;
        if (roundsEnabled) rows.forEach(r -> advanceRound(r.replayRound()));
        transaction.executeWithoutResult(tx -> {
            var decisions = rule.persistence() == null ? rows : applyReminders(rows);
            if (decisions.isEmpty()) return;
            var models = new LinkedHashMap<String,Decision>();
            for (var r : decisions) models.putIfAbsent(r.model() + "/" + r.code(), r);
            db.batchUpdate("""
                    INSERT INTO model_version (model_version, wind_code, feature_version, volatility_95, train_end)
                    VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE model_version = model_version
                    """, models.values().stream().map(r -> new Object[]{r.model(), r.code(),
                            "guoyuan-daily-v1", r.volatility95(), r.trainEnd()}).toList());
            // input_sha is NOT NULL. Conflicting retries fail closed under MySQL strict mode.
            db.batchUpdate("""
                    INSERT INTO risk_daily (rule_version,batch_id,wind_code,measure,trade_date,input_sha,result%s)
                    VALUES (?,?,?,?,?,?,?%s) AS incoming
                    ON DUPLICATE KEY UPDATE input_sha =
                       IF(risk_daily.input_sha=incoming.input_sha,risk_daily.input_sha,NULL)
                    """.formatted(roundsEnabled ? ",replay_round" : "", roundsEnabled ? ",?" : ""),
                    decisions.stream().map(r -> roundArgs(r.replayRound(), rule.version(),r.batch(),r.code(),r.measure(),
                            r.day(),r.inputHash(),r.payload())).toList());
            var alerts = decisions.stream().filter(r -> r.eventId()!=null).map(r -> roundArgs(r.replayRound(), r.eventId(),
                    rule.version(), r.batch(),r.code(),r.measure(),r.day(),r.payload())).toList();
            if (!alerts.isEmpty()) db.batchUpdate("""
                    INSERT INTO alert_event (event_id,rule_version,batch_id,wind_code,measure,trade_date,payload%s)
                    VALUES (?,?,?,?,?,?,?%s) ON DUPLICATE KEY UPDATE event_id = event_id
                    """.formatted(roundsEnabled ? ",replay_round" : "", roundsEnabled ? ",?" : ""), alerts);
        });
    }

    private Object[] roundArgs(long selected, Object... values) {
        if (!roundsEnabled) return values;
        var args = java.util.Arrays.copyOf(values, values.length + 1);
        args[values.length] = selected;
        return args;
    }

    private record Series(String batch, String code, String measure, long replayRound) {}
    private record Observation(Series series, LocalDate day) {}
    private record Cursor(LocalDate day, Decision.Timing timing) {}

    // Read the committed prefix under the same lock as the daily decision and outbox write.
    // No in-memory cursor survives a failed SQL transaction or a Kafka offset retry.
    private Cursor latest(Series key) {
        var last = db.query("""
                SELECT trade_date,result FROM risk_daily
                WHERE rule_version=? AND batch_id=? AND wind_code=? AND measure=?%s
                ORDER BY trade_date DESC LIMIT 1 FOR UPDATE
                """.formatted(filter(key.replayRound())), (r,i) -> new Cursor(r.getObject(1, LocalDate.class),
                Decision.Timing.read(json.readTree(r.getString(2)), rule)),
                rule.version(), key.batch(), key.code(), key.measure());
        return last.isEmpty() ? new Cursor(null, Decision.Timing.EMPTY) : last.getFirst();
    }

    private List<Decision> applyReminders(List<Decision> rows) {
        var cursors = new HashMap<Series, Cursor>();
        var seen = new HashMap<Observation, String>();
        var decisions = new ArrayList<Decision>(rows.size());
        for (var row : rows) {
            long selected = roundsEnabled ? row.replayRound() : 0L;
            var key = new Series(row.batch(), row.code(), row.measure(), selected);
            String prior = seen.putIfAbsent(new Observation(key, row.day()), row.inputHash());
            if (prior != null) {
                Policy.require(prior.equals(row.inputHash()), "Conflicting duplicate risk observation");
                continue;
            }
            var cursor = cursors.computeIfAbsent(key, this::latest);
            if (cursor.day() != null && !row.day().isAfter(cursor.day())) {
                var stored = db.queryForList("""
                        SELECT input_sha FROM risk_daily WHERE rule_version=? AND batch_id=?
                        AND wind_code=? AND measure=? AND trade_date=?%s FOR UPDATE
                        """.formatted(filter(selected)), String.class, rule.version(), row.batch(), row.code(), row.measure(), row.day());
                Policy.require(stored.equals(List.of(row.inputHash())), "Conflicting or out-of-order risk observation");
                continue;
            }
            var step = row.withReminder(rule, cursor.timing(), json);
            cursors.put(key, new Cursor(row.day(), step.timing()));
            decisions.add(step.decision());
        }
        return decisions;
    }

    List<Pending> pending() {
        return db.query("""
                SELECT event_id,payload FROM alert_event WHERE published_at IS NULL AND rule_version=?%s
                ORDER BY seq LIMIT 128
                """.formatted(filter(round)), (r,i) -> new Pending(r.getString(1), r.getString(2)), rule.version());
    }

    void delivered(List<Pending> confirmed) {
        if (!confirmed.isEmpty()) db.batchUpdate("""
                UPDATE alert_event SET published_at=CURRENT_TIMESTAMP(3)
                WHERE event_id=? AND published_at IS NULL
                """, confirmed.stream().map(p -> new Object[]{p.eventId()}).toList());
    }

    Stats stats() {
        String filter = filter(round);
        return db.queryForObject("""
                SELECT (SELECT COUNT(*) FROM risk_daily WHERE rule_version=?%s),
                       COUNT(*),COUNT(*)-COUNT(published_at) FROM alert_event WHERE rule_version=?%s
                """.formatted(filter, filter), (r,i) -> new Stats(r.getLong(1),r.getLong(2),r.getLong(3)), rule.version(), rule.version());
    }

    List<JsonNode> recentPublished() {
        return recentPublished(round);
    }

    List<JsonNode> recentPublished(long selected) {
        return db.query("""
                SELECT payload FROM alert_event WHERE rule_version=? AND published_at IS NOT NULL%s
                ORDER BY trade_date DESC, seq DESC LIMIT 30
                """.formatted(filter(selected)), (row, index) -> json.readTree(row.getString(1)), rule.version());
    }

    History history(String batch, String code, String measure, String before, int limit) {
        long selected = round;
        String filter = filter(selected);
        var current = db.query("""
                SELECT result FROM risk_daily WHERE rule_version=? AND batch_id=? AND wind_code=? AND measure=?%s
                ORDER BY trade_date DESC LIMIT 1
                """.formatted(filter), (r,i) -> json.readTree(r.getString(1)), rule.version(),batch,code,measure);
        var events = db.query("""
                SELECT payload FROM alert_event WHERE rule_version=? AND batch_id=? AND wind_code=? AND measure=?
                    AND trade_date < ?%s ORDER BY trade_date DESC LIMIT ?
                """.formatted(filter), (r,i) -> json.readTree(r.getString(1)), rule.version(),batch,code,measure,before,limit);
        var recent = db.query("""
                SELECT payload FROM alert_event WHERE rule_version=? AND batch_id=?%s
                ORDER BY trade_date DESC, wind_code ASC LIMIT 10
                """.formatted(filter), (r,i) -> json.readTree(r.getString(1)), rule.version(),batch);
        return new History(current, events, recent, overview(batch, selected));
    }

    // Review the same persisted observations as the Python low-score cohort. Never modify the outbox.
    // The full descending primary key lets MySQL stop after depth rows in each lateral index scan.
    // Ordering by trade_date alone sorts every observation in the series on MySQL 8.4.
    private List<Score> overview(String batch, long selected) {
        int depth = rule.onset() == null ? 1 : rule.onset().quiet() + 1;
        String filter = filter(selected);
        String lateralFilter = roundsEnabled ? " AND r.replay_round=" + selected : "";
        var windows = new LinkedHashMap<Series, List<JsonNode>>();
        db.query("""
                SELECT k.wind_code, k.measure, d.result FROM (
                    SELECT rule_version, batch_id, wind_code, measure
                    FROM risk_daily WHERE rule_version=? AND batch_id=?%s
                    GROUP BY rule_version, batch_id, wind_code, measure
                ) k JOIN LATERAL (
                    SELECT r.result, r.trade_date FROM risk_daily r
                    WHERE r.rule_version=k.rule_version AND r.batch_id=k.batch_id
                      AND r.wind_code=k.wind_code AND r.measure=k.measure%s
                    ORDER BY r.rule_version DESC, r.batch_id DESC, r.wind_code DESC,
                             r.measure DESC, r.trade_date DESC LIMIT ?
                ) d ON TRUE
                ORDER BY k.wind_code, k.measure, d.trade_date DESC
                """.formatted(filter, lateralFilter), r -> {
                    var key = new Series(batch, r.getString(1), r.getString(2), selected);
                    windows.computeIfAbsent(key, ignored -> new ArrayList<>(depth)).add(json.readTree(r.getString(3)));
                }, rule.version(), batch, depth);
        return windows.values().stream().map(rows -> score(rows, rule.onset(), rule.gate())).toList();
    }

    static Score score(List<JsonNode> newestFirst, OnsetModel onset, double gate) {
        JsonNode row = newestFirst.getFirst();
        Double value = row.hasNonNull("onset_score") ? Policy.number(row.get("onset_score")) : null;
        Boolean low = null, calm = null;
        if (onset != null) {
            // onset_ready already checks consecutive valid observations and the baseline's quiet clock.
            low = row.path("onset_ready").asBoolean(false) && value != null && value <= onset.threshold();
            calm = low && newestFirst.size() == onset.quiet() + 1 && newestFirst.stream()
                    .allMatch(r -> r.path("shock").isNumber() && r.get("shock").asDouble() < gate);
        }
        return new Score(row.required("wind_code").asString(), row.required("measure").asString(),
                row.required("trade_date").asString(), row.required("score").asDouble(),
                row.required("watch").asBoolean(), row.path("watch_entry").asBoolean(false),
                row.has("onset_alert") ? row.get("onset_alert").asBoolean() : null, value, low, calm);
    }
}
