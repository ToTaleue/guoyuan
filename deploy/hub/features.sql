-- Published result batches, evidence and late observations are retained together.
-- Archive via feature_package.py with row counts and checksums before retiring an inactive batch.
-- No delete TTL: the late audit participates in package verification and feature_latest counts.
-- The Flink inputs are transient. Materialized views route each acknowledged block
-- to warehouse tables with the same stable asset IDs as the historical facts.
CREATE TABLE IF NOT EXISTS feature_asset_lookup (
    batch_id FixedString(64),
    wind_code String,
    measure String,
    asset_id UInt64
) ENGINE = Join(ANY, LEFT, batch_id, wind_code, measure);

CREATE TABLE IF NOT EXISTS feature_result_publication (
    batch_id FixedString(64),
    result_batch_id FixedString(64),
    manifest_key String,
    published_at DateTime64(6, 'UTC') DEFAULT now64(6)
) ENGINE = MergeTree ORDER BY (batch_id, published_at, result_batch_id);

CREATE VIEW IF NOT EXISTS current_feature_result AS
SELECT batch_id, argMax(result_batch_id, tuple(published_at, result_batch_id)) AS result_batch_id
FROM feature_result_publication GROUP BY batch_id;

CREATE TABLE IF NOT EXISTS dws_asset_daily_feature (
    result_batch_id FixedString(64),
    asset_id UInt64,
    batch_id FixedString(64),
    wind_code LowCardinality(String),
    display_name LowCardinality(String),
    trade_date Date32,
    measure LowCardinality(String),
    unit LowCardinality(String),
    value Decimal(24,12),
    source_file_id FixedString(64),
    source_line UInt32,
    source_available_at Nullable(String),
    available_at Nullable(String),
    revision UInt64,
    kafka_partition UInt32,
    kafka_offset UInt64,
    simulated Bool,
    feature_version LowCardinality(String),
    change_unit LowCardinality(String),
    window_status LowCardinality(String),
    sample_count UInt8,
    return_1d Nullable(Float64),
    yield_change_1d_bp Nullable(Float64),
    volatility_20 Nullable(Float64),
    momentum_20 Nullable(Float64),
    drawdown_20 Nullable(Float64),
    reversal_5 Nullable(Float64),
    ma_20 Nullable(Float64),
    trend_20 Nullable(Float64),
    upper_20 Nullable(Float64),
    lower_20 Nullable(Float64),
    breakout Nullable(Int8),
    indicator_version LowCardinality(String),
    indicator_samples Nullable(UInt32),
    ema_12 Nullable(Float64),
    ema_26 Nullable(Float64),
    ema_50 Nullable(Float64),
    macd_dif Nullable(Float64),
    macd_dea Nullable(Float64),
    macd_hist_2x Nullable(Float64),
    macd_cross Nullable(Int8),
    rsi_14 Nullable(Float64),
    bollinger_lower_20 Nullable(Float64),
    bollinger_mid_20 Nullable(Float64),
    bollinger_upper_20 Nullable(Float64),
    downside_volatility_20 Nullable(Float64),
    volatility_percentile_252 Nullable(Float64),
    event_version LowCardinality(String),
    event_rule_id LowCardinality(String),
    event_z Float64,
    event_confirm UInt8,
    event_horizon UInt8,
    anomaly_z_20 Nullable(Float64),
    producer_ms Nullable(Int64),
    feature_calc_ns Nullable(UInt64),
    written_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(revision)
PARTITION BY toYear(trade_date)
ORDER BY (result_batch_id, asset_id, measure, trade_date);

CREATE TABLE IF NOT EXISTS ads_asset_daily_regime (
    result_batch_id FixedString(64),
    asset_id UInt64,
    batch_id FixedString(64),
    trade_date Date32,
    measure LowCardinality(String),
    revision UInt64,
    feature_version LowCardinality(String),
    model_version Nullable(String),
    state Nullable(UInt8),
    state_name Nullable(String),
    distance Nullable(Float64),
    separation Nullable(Float64),
    runner_up_name Nullable(String),
    distance_margin_sq Nullable(Float64),
    model_features Array(String),
    feature_contributions Array(Float64),
    model_train_end Nullable(Date32),
    volatility_95 Nullable(Float64),
    state_inference_ns Nullable(UInt64)
) ENGINE = ReplacingMergeTree(revision)
PARTITION BY toYear(trade_date)
ORDER BY (result_batch_id, asset_id, measure, trade_date);

CREATE TABLE IF NOT EXISTS ads_asset_pattern_event (
    result_batch_id FixedString(64),
    asset_id UInt64,
    batch_id FixedString(64),
    trade_date Date32,
    measure LowCardinality(String),
    revision UInt64,
    event_rule_id LowCardinality(String),
    event_id Nullable(String),
    event_types Array(String),
    previous_state_name Nullable(String),
    switch_start Nullable(Date32),
    cep_start Nullable(Date32),
    cep_start_z Nullable(Float64)
) ENGINE = ReplacingMergeTree(revision)
PARTITION BY toYear(trade_date)
ORDER BY (result_batch_id, asset_id, measure, trade_date, event_rule_id, assumeNotNull(event_id));

CREATE TABLE IF NOT EXISTS ads_asset_pattern_evidence (
    result_batch_id FixedString(64),
    asset_id UInt64,
    batch_id FixedString(64),
    wind_code LowCardinality(String),
    measure LowCardinality(String),
    trade_date Date32,
    event_id String,
    event_rule_id LowCardinality(String),
    shock_date Date32,
    shock_z Float64,
    gap UInt8
) ENGINE = ReplacingMergeTree
PARTITION BY toYear(trade_date)
ORDER BY (result_batch_id, asset_id, measure, trade_date, event_rule_id, event_id);

CREATE TABLE IF NOT EXISTS dws_market_daily_feature (
    result_batch_id FixedString(64),
    batch_id FixedString(64),
    trade_date Date32,
    group_version LowCardinality(String),
    equity_codes Array(String),
    equity_count UInt8,
    curve_count UInt8,
    aligned Bool,
    sample_count UInt8,
    covariance_60 Array(Nullable(Float64)),
    correlation_60 Array(Nullable(Float64)),
    mean_correlation_60 Nullable(Float64),
    risk_appetite_20 Nullable(Float64),
    spread_10y_1y_bp Nullable(Float64),
    spread_5y_1y_bp Nullable(Float64),
    spread_30y_10y_bp Nullable(Float64),
    turnover_trillion Nullable(Float64),
    liquidity_samples Nullable(UInt8),
    liquidity_20 Nullable(Float64),
    turnover_batch_id Nullable(String),
    turnover_source_file_id Nullable(String),
    turnover_source_row Nullable(UInt32),
    turnover_source_column Nullable(String),
    turnover_source_sheet Nullable(String),
    written_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree
PARTITION BY toYear(trade_date)
ORDER BY (result_batch_id, trade_date, group_version);

CREATE TABLE IF NOT EXISTS audit_flink_late_observation (
    result_batch_id FixedString(64),
    batch_id FixedString(64),
    wind_code LowCardinality(String),
    display_name LowCardinality(String),
    trade_date Date32,
    measure LowCardinality(String),
    unit LowCardinality(String),
    value Decimal(24,12),
    source_file_id FixedString(64),
    source_line UInt32,
    source_available_at Nullable(String),
    revision UInt64,
    kafka_partition UInt32,
    kafka_offset UInt64,
    simulated Bool,
    feature_version LowCardinality(String),
    received_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree
ORDER BY (result_batch_id, kafka_partition, kafka_offset);

CREATE TABLE IF NOT EXISTS flink_input_daily (
    result_batch_id FixedString(64),
    batch_id FixedString(64),
    wind_code LowCardinality(String),
    display_name LowCardinality(String),
    trade_date Date32,
    measure LowCardinality(String),
    unit LowCardinality(String),
    value Decimal(24,12),
    source_file_id FixedString(64),
    source_line UInt32,
    source_available_at Nullable(String),
    available_at Nullable(String),
    revision UInt64,
    kafka_partition UInt32,
    kafka_offset UInt64,
    simulated Bool,
    feature_version LowCardinality(String),
    change_unit LowCardinality(String),
    window_status LowCardinality(String),
    sample_count UInt8,
    return_1d Nullable(Float64),
    yield_change_1d_bp Nullable(Float64),
    volatility_20 Nullable(Float64),
    momentum_20 Nullable(Float64),
    drawdown_20 Nullable(Float64),
    reversal_5 Nullable(Float64),
    ma_20 Nullable(Float64),
    trend_20 Nullable(Float64),
    upper_20 Nullable(Float64),
    lower_20 Nullable(Float64),
    breakout Nullable(Int8),
    indicator_version LowCardinality(String),
    indicator_samples Nullable(UInt32),
    ema_12 Nullable(Float64),
    ema_26 Nullable(Float64),
    ema_50 Nullable(Float64),
    macd_dif Nullable(Float64),
    macd_dea Nullable(Float64),
    macd_hist_2x Nullable(Float64),
    macd_cross Nullable(Int8),
    rsi_14 Nullable(Float64),
    bollinger_lower_20 Nullable(Float64),
    bollinger_mid_20 Nullable(Float64),
    bollinger_upper_20 Nullable(Float64),
    downside_volatility_20 Nullable(Float64),
    volatility_percentile_252 Nullable(Float64),
    model_version Nullable(String),
    state Nullable(UInt8),
    state_name Nullable(String),
    distance Nullable(Float64),
    separation Nullable(Float64),
    runner_up_name Nullable(String),
    distance_margin_sq Nullable(Float64),
    model_features Array(String),
    feature_contributions Array(Float64),
    model_train_end Nullable(Date32),
    event_version LowCardinality(String),
    event_rule_id LowCardinality(String),
    event_z Float64,
    event_confirm UInt8,
    event_horizon UInt8,
    event_id Nullable(String),
    event_types Array(String),
    anomaly_z_20 Nullable(Float64),
    previous_state_name Nullable(String),
    switch_start Nullable(Date32),
    cep_start Nullable(Date32),
    cep_start_z Nullable(Float64),
    producer_ms Nullable(Int64),
    feature_calc_ns Nullable(UInt64),
    state_inference_ns Nullable(UInt64),
    volatility_95 Nullable(Float64),
    written_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = Null;

CREATE TABLE IF NOT EXISTS flink_input_cep_match (
    result_batch_id FixedString(64),
    batch_id FixedString(64),
    wind_code LowCardinality(String),
    measure LowCardinality(String),
    trade_date Date32,
    event_id String,
    event_rule_id LowCardinality(String),
    shock_date Date32,
    shock_z Float64,
    gap UInt8
) ENGINE = Null;

CREATE TABLE IF NOT EXISTS flink_input_late (
    result_batch_id FixedString(64),
    batch_id FixedString(64),
    wind_code LowCardinality(String),
    display_name LowCardinality(String),
    trade_date Date32,
    measure LowCardinality(String),
    unit LowCardinality(String),
    value Decimal(24,12),
    source_file_id FixedString(64),
    source_line UInt32,
    source_available_at Nullable(String),
    revision UInt64,
    kafka_partition UInt32,
    kafka_offset UInt64,
    simulated Bool,
    feature_version LowCardinality(String),
    received_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = Null;

CREATE TABLE IF NOT EXISTS flink_input_market_group (
    result_batch_id FixedString(64),
    batch_id FixedString(64),
    trade_date Date32,
    group_version LowCardinality(String),
    equity_codes Array(String),
    equity_count UInt8,
    curve_count UInt8,
    aligned Bool,
    sample_count UInt8,
    covariance_60 Array(Nullable(Float64)),
    correlation_60 Array(Nullable(Float64)),
    mean_correlation_60 Nullable(Float64),
    risk_appetite_20 Nullable(Float64),
    spread_10y_1y_bp Nullable(Float64),
    spread_5y_1y_bp Nullable(Float64),
    spread_30y_10y_bp Nullable(Float64),
    turnover_trillion Nullable(Float64),
    liquidity_samples Nullable(UInt8),
    liquidity_20 Nullable(Float64),
    turnover_batch_id Nullable(String),
    turnover_source_file_id Nullable(String),
    turnover_source_row Nullable(UInt32),
    turnover_source_column Nullable(String),
    turnover_source_sheet Nullable(String),
    written_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = Null;

CREATE MATERIALIZED VIEW IF NOT EXISTS flink_route_asset_features TO dws_asset_daily_feature
DEFINER = CURRENT_USER SQL SECURITY DEFINER AS
SELECT * EXCEPT (model_version, state, state_name, distance, separation, runner_up_name, distance_margin_sq, model_features, feature_contributions, model_train_end, volatility_95, event_id, event_types, previous_state_name, switch_start, cep_start, cep_start_z, state_inference_ns),
       joinGet('guoyuan_data.feature_asset_lookup', 'asset_id', batch_id, wind_code, measure) AS asset_id
FROM flink_input_daily
WHERE throwIf(asset_id = 0, 'Missing historical asset mapping') = 0;

CREATE MATERIALIZED VIEW IF NOT EXISTS flink_route_regimes TO ads_asset_daily_regime
DEFINER = CURRENT_USER SQL SECURITY DEFINER AS
SELECT result_batch_id, joinGet('guoyuan_data.feature_asset_lookup', 'asset_id', batch_id, wind_code, measure) AS asset_id, batch_id, trade_date, measure, revision, feature_version,
       model_version, state, state_name, distance, separation, runner_up_name, distance_margin_sq, model_features, feature_contributions, model_train_end, volatility_95, state_inference_ns
FROM flink_input_daily
WHERE throwIf(asset_id = 0, 'Missing historical asset mapping') = 0 AND state IS NOT NULL;

CREATE MATERIALIZED VIEW IF NOT EXISTS flink_route_events TO ads_asset_pattern_event
DEFINER = CURRENT_USER SQL SECURITY DEFINER AS
SELECT result_batch_id, joinGet('guoyuan_data.feature_asset_lookup', 'asset_id', batch_id, wind_code, measure) AS asset_id, batch_id, trade_date, measure, revision, event_rule_id,
       event_id, event_types, previous_state_name, switch_start, cep_start, cep_start_z
FROM flink_input_daily
WHERE throwIf(asset_id = 0, 'Missing historical asset mapping') = 0 AND event_id IS NOT NULL AND notEmpty(event_types);

CREATE MATERIALIZED VIEW IF NOT EXISTS flink_route_evidence TO ads_asset_pattern_evidence
DEFINER = CURRENT_USER SQL SECURITY DEFINER AS
SELECT *, joinGet('guoyuan_data.feature_asset_lookup', 'asset_id', batch_id, wind_code, measure) AS asset_id
FROM flink_input_cep_match
WHERE throwIf(asset_id = 0, 'Missing historical asset mapping') = 0;

CREATE MATERIALIZED VIEW IF NOT EXISTS flink_route_market TO dws_market_daily_feature
DEFINER = CURRENT_USER SQL SECURITY DEFINER AS
SELECT *
FROM flink_input_market_group;

CREATE MATERIALIZED VIEW IF NOT EXISTS flink_route_late TO audit_flink_late_observation
DEFINER = CURRENT_USER SQL SECURITY DEFINER AS
SELECT *
FROM flink_input_late;

-- Precompute each published series' date and count once. The latest request reads
-- just these keys and their wide rows instead of rejoining every historical state.
CREATE TABLE IF NOT EXISTS feature_latest_index (
    result_batch_id FixedString(64),
    batch_id FixedString(64),
    asset_id UInt64,
    measure LowCardinality(String),
    trade_date Date32,
    observations UInt64
) ENGINE = ReplacingMergeTree ORDER BY (result_batch_id, asset_id, measure);

CREATE OR REPLACE VIEW feature_daily AS
SELECT d.* EXCEPT (result_batch_id, asset_id, batch_id, trade_date, measure, revision, feature_version, event_rule_id),
       d.asset_id AS asset_id, d.batch_id AS batch_id, d.trade_date AS trade_date,
       d.measure AS measure, d.revision AS revision, d.feature_version AS feature_version,
       d.event_rule_id AS event_rule_id,
       r.model_version AS model_version, r.state AS state, r.state_name AS state_name, r.distance AS distance, r.separation AS separation, r.runner_up_name AS runner_up_name,
       r.distance_margin_sq AS distance_margin_sq, r.model_features AS model_features, r.feature_contributions AS feature_contributions, r.model_train_end AS model_train_end, r.volatility_95 AS volatility_95,
       r.state_inference_ns AS state_inference_ns,
       e.event_id AS event_id, e.event_types AS event_types, e.previous_state_name AS previous_state_name, e.switch_start AS switch_start, e.cep_start AS cep_start, e.cep_start_z AS cep_start_z
FROM (SELECT * FROM dws_asset_daily_feature FINAL WHERE (batch_id, result_batch_id) IN (SELECT batch_id, result_batch_id FROM current_feature_result)) AS d
LEFT ANY JOIN (SELECT * FROM ads_asset_daily_regime FINAL WHERE (batch_id, result_batch_id) IN (SELECT batch_id, result_batch_id FROM current_feature_result)) AS r
USING (result_batch_id, asset_id, measure, trade_date)
LEFT ANY JOIN (SELECT * FROM ads_asset_pattern_event FINAL WHERE (batch_id, result_batch_id) IN (SELECT batch_id, result_batch_id FROM current_feature_result)) AS e
USING (result_batch_id, asset_id, measure, trade_date);

CREATE VIEW IF NOT EXISTS feature_market_group AS
SELECT * EXCEPT (result_batch_id) FROM dws_market_daily_feature FINAL
WHERE (batch_id, result_batch_id) IN (SELECT batch_id, result_batch_id FROM current_feature_result);

CREATE VIEW IF NOT EXISTS feature_cep_match AS
SELECT * EXCEPT (result_batch_id) FROM ads_asset_pattern_evidence FINAL
WHERE (batch_id, result_batch_id) IN (SELECT batch_id, result_batch_id FROM current_feature_result);

CREATE VIEW IF NOT EXISTS feature_late AS
SELECT * EXCEPT (result_batch_id) FROM audit_flink_late_observation FINAL
WHERE result_batch_id IN (SELECT result_batch_id FROM current_feature_result);

CREATE OR REPLACE VIEW feature_latest AS
WITH latest AS (
    SELECT * FROM feature_latest_index FINAL
    WHERE (batch_id, result_batch_id) IN (SELECT batch_id, result_batch_id FROM current_feature_result)
)
SELECT d.* EXCEPT (result_batch_id, asset_id, batch_id, trade_date, measure, revision, feature_version, event_rule_id),
       d.asset_id AS asset_id, d.batch_id AS batch_id, d.trade_date AS trade_date,
       d.measure AS measure, d.revision AS revision, d.feature_version AS feature_version,
       d.event_rule_id AS event_rule_id, i.observations AS observations,
       (SELECT count() FROM feature_late) AS late_count,
       r.model_version AS model_version, r.state AS state, r.state_name AS state_name, r.distance AS distance, r.separation AS separation, r.runner_up_name AS runner_up_name,
       r.distance_margin_sq AS distance_margin_sq, r.model_features AS model_features, r.feature_contributions AS feature_contributions, r.model_train_end AS model_train_end, r.volatility_95 AS volatility_95,
       r.state_inference_ns AS state_inference_ns,
       e.event_id AS event_id, e.event_types AS event_types, e.previous_state_name AS previous_state_name, e.switch_start AS switch_start, e.cep_start AS cep_start, e.cep_start_z AS cep_start_z
FROM (SELECT * FROM dws_asset_daily_feature FINAL WHERE (result_batch_id, asset_id, measure, trade_date) IN (SELECT result_batch_id, asset_id, measure, trade_date FROM latest)) AS d
LEFT ANY JOIN (SELECT * FROM ads_asset_daily_regime FINAL WHERE (result_batch_id, asset_id, measure, trade_date) IN (SELECT result_batch_id, asset_id, measure, trade_date FROM latest)) AS r
USING (result_batch_id, asset_id, measure, trade_date)
LEFT ANY JOIN (SELECT * FROM ads_asset_pattern_event FINAL WHERE (result_batch_id, asset_id, measure, trade_date) IN (SELECT result_batch_id, asset_id, measure, trade_date FROM latest)) AS e
USING (result_batch_id, asset_id, measure, trade_date)
INNER ANY JOIN latest AS i USING (result_batch_id, asset_id, measure, trade_date);
