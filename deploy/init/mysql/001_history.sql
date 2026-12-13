CREATE TABLE IF NOT EXISTS ingest_package (
    package_id CHAR(64) CHARACTER SET ascii PRIMARY KEY,
    schema_version INT UNSIGNED NOT NULL,
    status VARCHAR(16) NOT NULL,
    error TEXT,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    ready_at DATETIME(6)
);

CREATE TABLE IF NOT EXISTS source_file (
    source_file_id CHAR(64) CHARACTER SET ascii PRIMARY KEY,
    source_name VARCHAR(512) NOT NULL,
    object_key VARCHAR(1024) NOT NULL,
    size_bytes BIGINT UNSIGNED NOT NULL
);

CREATE TABLE IF NOT EXISTS ingest_batch (
    batch_id CHAR(64) CHARACTER SET ascii PRIMARY KEY,
    package_id CHAR(64) CHARACTER SET ascii NOT NULL,
    dataset VARCHAR(64) NOT NULL,
    manifest_key VARCHAR(1024) NOT NULL,
    status VARCHAR(16) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    ready_at DATETIME(6),
    FOREIGN KEY (package_id) REFERENCES ingest_package(package_id)
);

CREATE TABLE IF NOT EXISTS ingest_result (
    batch_id CHAR(64) CHARACTER SET ascii NOT NULL,
    target_table VARCHAR(64) NOT NULL,
    status VARCHAR(16) NOT NULL,
    row_count BIGINT UNSIGNED NOT NULL,
    error TEXT,
    PRIMARY KEY (batch_id, target_table),
    FOREIGN KEY (batch_id) REFERENCES ingest_batch(batch_id)
);

CREATE TABLE IF NOT EXISTS dim_asset (
    asset_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    wind_code VARCHAR(40) COLLATE utf8mb4_bin NOT NULL UNIQUE,
    asset_class VARCHAR(64) NOT NULL,
    name VARCHAR(255) NOT NULL,
    measure VARCHAR(16) NOT NULL,
    unit VARCHAR(40) NOT NULL,
    calendar VARCHAR(255) NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    row_count BIGINT UNSIGNED NOT NULL,
    note TEXT,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
);

CREATE TABLE IF NOT EXISTS dim_indicator (
    indicator_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    indicator_code VARCHAR(128) COLLATE utf8mb4_bin NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    frequency VARCHAR(16),
    unit VARCHAR(40),
    note TEXT,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
);

CREATE TABLE IF NOT EXISTS dim_indicator_definition (
    series_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    series_code VARCHAR(128) COLLATE utf8mb4_bin NOT NULL UNIQUE,
    category VARCHAR(64) NOT NULL,
    indicator_group VARCHAR(128) NOT NULL,
    name VARCHAR(255) NOT NULL,
    region_code INT UNSIGNED NOT NULL,
    value_kind VARCHAR(24) NOT NULL,
    subject VARCHAR(128),
    source_name VARCHAR(128),
    frequency VARCHAR(16),
    measure_type VARCHAR(32),
    period_basis VARCHAR(32),
    seasonal_adjustment VARCHAR(16),
    unit VARCHAR(40),
    vote_options JSON NOT NULL,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
);
