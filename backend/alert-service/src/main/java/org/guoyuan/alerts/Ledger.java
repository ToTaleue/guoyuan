package org.guoyuan.alerts;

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
    record Score(String code, String measure, String day, double score, boolean watch) {}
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
        var models = new LinkedHashMap<String,Decision>();
        for (var r : rows) models.putIfAbsent(r.model() + "/" + r.code(), r);
        transaction.executeWithoutResult(tx -> {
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
                    """, rows.stream().map(r -> new Object[]{rule.version(),r.batch(),r.code(),r.measure(),
                            r.day(),r.inputHash(),r.payload()}).toList());
            var alerts = rows.stream().filter(r -> r.eventId()!=null).map(r -> new Object[]{r.eventId(),
                    rule.version(), r.batch(),r.code(),r.measure(),r.day(),r.payload()}).toList();
            if (!alerts.isEmpty()) db.batchUpdate("""
                    INSERT INTO alert_event (event_id,rule_version,batch_id,wind_code,measure,trade_date,payload)
                    VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE event_id = event_id
                    """, alerts);
        });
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

    List<JsonNode> recentPublished() {
        return db.query("""
                SELECT payload FROM alert_event WHERE rule_version=? AND published_at IS NOT NULL
                ORDER BY trade_date DESC, seq DESC LIMIT 30
                """, (row, index) -> json.readTree(row.getString(1)), rule.version());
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
                            result.required("score").asDouble(), result.required("watch").asBoolean());
                }, rule.version(),batch);
        return new History(current, events, recent, overview);
    }
}
