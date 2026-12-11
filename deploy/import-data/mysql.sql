CREATE TABLE IF NOT EXISTS ingest_batch (
    batch_id CHAR(64) PRIMARY KEY,
    schema_version INT UNSIGNED NOT NULL,
    manifest_sha256 CHAR(64) NOT NULL,
    manifest_key VARCHAR(255) NOT NULL,
    catalog_sha256 CHAR(64) NOT NULL,
    ready_at DATETIME(6)
);

CREATE TABLE IF NOT EXISTS market_source (
    batch_id CHAR(64) NOT NULL,
    asset_id VARCHAR(40) NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    source_name VARCHAR(255) NOT NULL,
    source_file_id CHAR(64) NOT NULL,
    calendar VARCHAR(255) NOT NULL,
    measure VARCHAR(16) NOT NULL,
    input_rows BIGINT UNSIGNED NOT NULL,
    accepted_rows BIGINT UNSIGNED NOT NULL,
    duplicate_rows BIGINT UNSIGNED NOT NULL,
    rejected_rows BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (batch_id, asset_id),
    FOREIGN KEY (batch_id) REFERENCES ingest_batch (batch_id)
);

CREATE TABLE IF NOT EXISTS ingest_result (
    batch_id CHAR(64) NOT NULL,
    target_table VARCHAR(40) NOT NULL,
    row_count BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (batch_id, target_table),
    FOREIGN KEY (batch_id) REFERENCES ingest_batch (batch_id)
);
