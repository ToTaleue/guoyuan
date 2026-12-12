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
    model_version Nullable(String),
    state Nullable(UInt8),
    state_name Nullable(String),
    distance Nullable(Float64),
    separation Nullable(Float64),
    volatility_95 Nullable(Float64),
    written_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(revision)
PARTITION BY toYYYYMM(trade_date)
ORDER BY (batch_id, wind_code, measure, trade_date);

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
