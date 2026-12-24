CREATE TABLE IF NOT EXISTS feature_version (
    version_id VARCHAR(128) PRIMARY KEY, factors JSON NOT NULL
);
CREATE TABLE IF NOT EXISTS feature_definition (
    version_id VARCHAR(128) NOT NULL, feature_key VARCHAR(64) NOT NULL, sort_index SMALLINT NOT NULL,
    definition JSON NOT NULL, checksum CHAR(64) NOT NULL, listed BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (version_id, feature_key),
    FOREIGN KEY (version_id) REFERENCES feature_version(version_id)
);
CREATE TABLE IF NOT EXISTS feature_listing_change (
    change_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    version_id VARCHAR(128) NOT NULL, feature_key VARCHAR(64) NOT NULL,
    revision INT UNSIGNED NOT NULL, definition_checksum CHAR(64) NOT NULL,
    was_listed BOOLEAN NOT NULL, now_listed BOOLEAN NOT NULL,
    actor VARCHAR(64) NOT NULL, reason VARCHAR(256) NOT NULL,
    changed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY listing_revision (version_id, feature_key, revision),
    FOREIGN KEY (version_id, feature_key) REFERENCES feature_definition(version_id, feature_key),
    CHECK (was_listed <> now_listed)
);
CREATE TABLE IF NOT EXISTS alert_rule (
    rule_version CHAR(64) PRIMARY KEY, checksum CHAR(64) NOT NULL,
    profile VARCHAR(16) NOT NULL, definition JSON NOT NULL, registered_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS model_version (
    model_version VARCHAR(64) NOT NULL, wind_code VARCHAR(48) NOT NULL,
    feature_version VARCHAR(128) NOT NULL, volatility_95 DOUBLE NOT NULL, train_end DATE,
    PRIMARY KEY (model_version, wind_code)
);
CREATE TABLE IF NOT EXISTS risk_daily (
    rule_version CHAR(64) NOT NULL, batch_id CHAR(64) NOT NULL, wind_code VARCHAR(48) NOT NULL,
    measure VARCHAR(8) NOT NULL, trade_date DATE NOT NULL, input_sha CHAR(64) NOT NULL, result JSON NOT NULL,
    PRIMARY KEY (rule_version, batch_id, wind_code, measure, trade_date)
);
CREATE TABLE IF NOT EXISTS alert_event (
    seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, event_id CHAR(64) NOT NULL UNIQUE,
    rule_version CHAR(64) NOT NULL, batch_id CHAR(64) NOT NULL, wind_code VARCHAR(48) NOT NULL,
    measure VARCHAR(8) NOT NULL, trade_date DATE NOT NULL, payload JSON NOT NULL,
    created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3), published_at TIMESTAMP(3),
    KEY pending (published_at, seq), KEY history (rule_version, batch_id, wind_code, measure, trade_date)
);
