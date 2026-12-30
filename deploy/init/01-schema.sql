-- Replay history and late observations are retained until the entire replay project is retired.
-- Preserve the source package, model, rule and verified archive before manually reclaiming volumes.
-- No date-based deletion TTL: recovery verifies whole-batch rows and late counts.
CREATE DATABASE IF NOT EXISTS guoyuan;

CREATE TABLE IF NOT EXISTS guoyuan.daily
(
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
)
ENGINE = ReplacingMergeTree(revision)
PARTITION BY toYear(trade_date)
ORDER BY (batch_id, wind_code, measure, trade_date);

-- Expose only the active parts of the two tables used by the replay snapshot.
CREATE VIEW IF NOT EXISTS guoyuan.replay_snapshot_parts SQL SECURITY DEFINER AS
SELECT arraySort(groupArray((table, name))) AS parts
FROM system.parts
WHERE database = 'guoyuan' AND table IN ('daily', 'late') AND active;

-- A native Flink CEP match is evidence for an existing event, never a second alert.
CREATE TABLE IF NOT EXISTS guoyuan.cep_match
(
    batch_id FixedString(64),
    wind_code LowCardinality(String),
    measure LowCardinality(String),
    trade_date Date32,
    event_id String,
    event_rule_id LowCardinality(String),
    shock_date Date32,
    shock_z Float64,
    gap UInt8
)
ENGINE = ReplacingMergeTree
ORDER BY (batch_id, wind_code, measure, trade_date, event_rule_id, event_id);

CREATE TABLE IF NOT EXISTS guoyuan.late
(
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
)
ENGINE = ReplacingMergeTree
ORDER BY (batch_id, kafka_partition, kafka_offset);

CREATE TABLE IF NOT EXISTS guoyuan.market_group
(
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
)
ENGINE = ReplacingMergeTree
PARTITION BY toYYYYMM(trade_date)
ORDER BY (batch_id, group_version, trade_date);
