CREATE TABLE IF NOT EXISTS dwd_calendar_source (
    batch_id FixedString(64),
    release_id FixedString(64),
    source_file_id FixedString(64),
    source_sheet String,
    source_row UInt32
) ENGINE = MergeTree
ORDER BY (batch_id, release_id);
