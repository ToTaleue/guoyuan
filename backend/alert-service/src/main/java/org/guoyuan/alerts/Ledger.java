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
                 Boolean onsetAlert, Double onsetScore) {}
    record History(List<JsonNode> latest, List<JsonNode> events, List<JsonNode> recent, List<Score> overview) {}

    private final JdbcTemplate db;
    private final TransactionTemplate transaction;
    private final Policy rule;
    private final ObjectMapper json;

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
                    INSERT INTO risk_daily (rule_version,batch_id,wind_code,measure,trade_date,input_sha,result)
                    VALUES (?,?,?,?,?,?,?) AS incoming
                    ON DUPLICATE KEY UPDATE input_sha =
                       IF(risk_daily.input_sha=incoming.input_sha,risk_daily.input_sha,NULL)
                    """, decisions.stream().map(r -> new Object[]{rule.version(),r.batch(),r.code(),r.measure(),
                            r.day(),r.inputHash(),r.payload()}).toList());
            var alerts = decisions.stream().filter(r -> r.eventId()!=null).map(r -> new Object[]{r.eventId(),
                    rule.version(), r.batch(),r.code(),r.measure(),r.day(),r.payload()}).toList();
            if (!alerts.isEmpty()) db.batchUpdate("""
                    INSERT INTO alert_event (event_id,rule_version,batch_id,wind_code,measure,trade_date,payload)
                    VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE event_id = event_id
                    """, alerts);
        });
    }

    private record Series(String batch, String code, String measure) {}
    private record Observation(Series series, LocalDate day) {}
    private record Cursor(LocalDate day, Decision.Timing timing) {}

    // Read the committed prefix under the same lock as the daily decision and outbox write.
    // No in-memory cursor survives a failed SQL transaction or a Kafka offset retry.
    private Cursor latest(Series key) {
        var last = db.query("""
                SELECT trade_date,result FROM risk_daily
                WHERE rule_version=? AND batch_id=? AND wind_code=? AND measure=?
                ORDER BY trade_date DESC LIMIT 1 FOR UPDATE
                """, (r,i) -> new Cursor(r.getObject(1, LocalDate.class),
                Decision.Timing.read(json.readTree(r.getString(2)), rule)),
                rule.version(), key.batch(), key.code(), key.measure());
        return last.isEmpty() ? new Cursor(null, Decision.Timing.EMPTY) : last.getFirst();
    }

    private List<Decision> applyReminders(List<Decision> rows) {
        var cursors = new HashMap<Series, Cursor>();
        var seen = new HashMap<Observation, String>();
        var decisions = new ArrayList<Decision>(rows.size());
        for (var row : rows) {
            var key = new Series(row.batch(), row.code(), row.measure());
            String prior = seen.putIfAbsent(new Observation(key, row.day()), row.inputHash());
            if (prior != null) {
                Policy.require(prior.equals(row.inputHash()), "Conflicting duplicate risk observation");
                continue;
            }
            var cursor = cursors.computeIfAbsent(key, this::latest);
            if (cursor.day() != null && !row.day().isAfter(cursor.day())) {
                var stored = db.queryForList("""
                        SELECT input_sha FROM risk_daily WHERE rule_version=? AND batch_id=?
                        AND wind_code=? AND measure=? AND trade_date=? FOR UPDATE
                        """, String.class, rule.version(), row.batch(), row.code(), row.measure(), row.day());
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
                SELECT event_id,payload FROM alert_event WHERE published_at IS NULL AND rule_version=?
                ORDER BY seq LIMIT 128
                """, (r,i) -> new Pending(r.getString(1), r.getString(2)), rule.version());
    }

    void delivered(List<Pending> confirmed) {
        if (!confirmed.isEmpty()) db.batchUpdate("""
                UPDATE alert_event SET published_at=CURRENT_TIMESTAMP(3)
                WHERE event_id=? AND published_at IS NULL
                """, confirmed.stream().map(p -> new Object[]{p.eventId()}).toList());
    }

    Stats stats() {
        return db.queryForObject("""
                SELECT (SELECT COUNT(*) FROM risk_daily WHERE rule_version=?),
                       COUNT(*),COUNT(*)-COUNT(published_at) FROM alert_event WHERE rule_version=?
                """, (r,i) -> new Stats(r.getLong(1),r.getLong(2),r.getLong(3)), rule.version(), rule.version());
    }

    History history(String batch, String code, String measure, String before, int limit) {
        var current = db.query("""
                SELECT result FROM risk_daily WHERE rule_version=? AND batch_id=? AND wind_code=? AND measure=?
                ORDER BY trade_date DESC LIMIT 1
                """, (r,i) -> json.readTree(r.getString(1)), rule.version(),batch,code,measure);
        var events = db.query("""
                SELECT payload FROM alert_event WHERE rule_version=? AND batch_id=? AND wind_code=? AND measure=?
                    AND trade_date < ? ORDER BY trade_date DESC LIMIT ?
                """, (r,i) -> json.readTree(r.getString(1)), rule.version(),batch,code,measure,before,limit);
        var recent = db.query("""
                SELECT payload FROM alert_event WHERE rule_version=? AND batch_id=?
                ORDER BY trade_date DESC, wind_code ASC LIMIT 10
                """, (r,i) -> json.readTree(r.getString(1)), rule.version(),batch);
        // A stale decision must never be shown against a newer quote. The UI joins on the observation day.
        var overview = db.query("""
                SELECT d.wind_code, d.measure, d.trade_date, d.result FROM risk_daily d
                JOIN (
                    SELECT rule_version, batch_id, wind_code, measure, MAX(trade_date) AS trade_date
                    FROM risk_daily WHERE rule_version=? AND batch_id=?
                    GROUP BY rule_version, batch_id, wind_code, measure
                ) t USING (rule_version,batch_id,wind_code,measure,trade_date)
                ORDER BY d.wind_code, d.measure
                """, (r,i) -> {
                    var result = json.readTree(r.getString(4));
                    return new Score(r.getString(1), r.getString(2), r.getString(3),
                            result.required("score").asDouble(), result.required("watch").asBoolean(),
                            result.path("watch_entry").asBoolean(false),
                            result.has("onset_alert") ? result.get("onset_alert").asBoolean() : null,
                            result.hasNonNull("onset_score") ? result.get("onset_score").asDouble() : null);
                }, rule.version(),batch);
        return new History(current, events, recent, overview);
    }
}
