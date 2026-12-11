CREATE TABLE IF NOT EXISTS market_daily (
    asset_id String,
    trade_date Date,
    measure String,
    value Decimal(24, 12),
    unit String,
    available_at Nullable(DateTime64(3, 'UTC')),
    source_file_id String,
    source_line UInt32,
    batch_id String
)
ENGINE = ReplacingMergeTree
ORDER BY (batch_id, asset_id, trade_date, measure)
