-- Retain all historical facts for reproducible backtests and source reconciliation.
-- Archive raw files, facts and batch manifests in guoyuan-ods before any manual retirement.
-- No date-based deletion TTL: the historical package includes decades of observations.
CREATE TABLE IF NOT EXISTS dwd_asset_daily (
    asset_id UInt64,
    trade_date Date32,
    measure LowCardinality(String),
    value Decimal(24, 12),
    source_file_id FixedString(64),
    source_line UInt32,
    batch_id FixedString(64),
    imported_at DateTime64(6, 'UTC') DEFAULT now64(6)
) ENGINE = MergeTree
PARTITION BY toYear(trade_date)
ORDER BY (asset_id, trade_date, measure);

CREATE TABLE IF NOT EXISTS dwd_indicator_value (
    indicator_id UInt64,
    observation_date Date32,
    value Decimal(38, 20),
    available_at Nullable(DateTime64(6, 'UTC')),
    source_file_id FixedString(64),
    source_sheet String,
    source_row UInt32,
    source_column String,
    batch_id FixedString(64),
    imported_at DateTime64(6, 'UTC') DEFAULT now64(6)
) ENGINE = MergeTree
PARTITION BY toYear(observation_date)
ORDER BY (indicator_id, observation_date);

CREATE TABLE IF NOT EXISTS dwd_calendar_release (
    release_id FixedString(64),
    release_version UInt32 DEFAULT 1,
    series_id Nullable(UInt64),
    region_code UInt32,
    release_date Date32,
    release_clock UInt32,
    observation_start Nullable(Date32),
    observation_end Nullable(Date32),
    release_stage Nullable(String),
    available_at Nullable(DateTime64(6, 'UTC')),
    fallback_name Nullable(String),
    former_value Nullable(Decimal(38, 20)),
    former_status LowCardinality(String),
    former_detail Tuple(lower Nullable(Decimal(38, 20)), upper Nullable(Decimal(38, 20)), votes Map(String, UInt16), reference_value Nullable(Decimal(38, 20)), reference_kind Nullable(String)),
    forecast_value Nullable(Decimal(38, 20)),
    forecast_status LowCardinality(String),
    forecast_detail Tuple(lower Nullable(Decimal(38, 20)), upper Nullable(Decimal(38, 20)), votes Map(String, UInt16), reference_value Nullable(Decimal(38, 20)), reference_kind Nullable(String)),
    actual_value Nullable(Decimal(38, 20)),
    actual_status LowCardinality(String),
    actual_detail Tuple(lower Nullable(Decimal(38, 20)), upper Nullable(Decimal(38, 20)), votes Map(String, UInt16), reference_value Nullable(Decimal(38, 20)), reference_kind Nullable(String)),
    batch_id FixedString(64)
) ENGINE = MergeTree
PARTITION BY toYear(release_date)
ORDER BY (release_date, release_clock, release_id, release_version);
