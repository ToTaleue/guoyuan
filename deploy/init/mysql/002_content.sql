CREATE TABLE IF NOT EXISTS dim_publisher (
    publisher_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source_type VARCHAR(24) NOT NULL,
    subject_type VARCHAR(16) NOT NULL,
    source_subject_key VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    handle VARCHAR(255),
    UNIQUE KEY publisher_identity (source_type, subject_type, source_subject_key)
);

CREATE TABLE IF NOT EXISTS dwd_content_item (
    content_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source_type VARCHAR(24) NOT NULL,
    source_record_key VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
    source_file_id CHAR(64) CHARACTER SET ascii NOT NULL,
    source_locator VARCHAR(512) NOT NULL,
    publisher_id BIGINT UNSIGNED,
    author_id BIGINT UNSIGNED,
    source_url TEXT,
    title TEXT,
    source_coverage VARCHAR(24) NOT NULL,
    detail_object_key VARCHAR(512) NOT NULL,
    cover_object_key VARCHAR(512),
    detail_revision CHAR(64) CHARACTER SET ascii NOT NULL,
    content_date DATE NOT NULL,
    published_at DATETIME(6),
    summary TEXT,
    context_status VARCHAR(24),
    extraction_version CHAR(64) CHARACTER SET ascii,
    UNIQUE KEY item_identity (source_type, source_record_key),
    KEY content_date_id (content_date, content_id),
    KEY publisher_date (publisher_id, content_date, content_id),
    KEY author_date (author_id, content_date, content_id),
    FOREIGN KEY (source_file_id) REFERENCES source_file(source_file_id),
    FOREIGN KEY (publisher_id) REFERENCES dim_publisher(publisher_id),
    FOREIGN KEY (author_id) REFERENCES dim_publisher(publisher_id)
);

CREATE TABLE IF NOT EXISTS dwd_content_asset_impact (
    impact_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    content_id BIGINT UNSIGNED NOT NULL,
    asset_id BIGINT UNSIGNED,
    asset_mention VARCHAR(255) NOT NULL,
    asset_type VARCHAR(16) NOT NULL,
    content_date DATE NOT NULL,
    direction VARCHAR(16) NOT NULL,
    statement_type VARCHAR(16) NOT NULL,
    attribution VARCHAR(255),
    horizon_text VARCHAR(128),
    condition_text TEXT,
    evidence TEXT NOT NULL,
    evidence_source VARCHAR(16) NOT NULL,
    evidence_image_key VARCHAR(512),
    evidence_ref JSON NOT NULL,
    KEY asset_date (asset_id, content_date, content_id),
    KEY content_impacts (content_id),
    FOREIGN KEY (content_id) REFERENCES dwd_content_item(content_id),
    FOREIGN KEY (asset_id) REFERENCES dim_asset(asset_id)
);

CREATE TABLE IF NOT EXISTS content_extraction_run (
    job_key CHAR(64) CHARACTER SET ascii PRIMARY KEY,
    content_id BIGINT UNSIGNED NOT NULL,
    input_revision CHAR(64) CHARACTER SET ascii NOT NULL,
    extraction_version CHAR(64) CHARACTER SET ascii NOT NULL,
    result_object_key VARCHAR(512) NOT NULL,
    status VARCHAR(24) NOT NULL,
    review_reasons JSON NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    FOREIGN KEY (content_id) REFERENCES dwd_content_item(content_id)
);

CREATE TABLE IF NOT EXISTS content_index_pending (
    content_id BIGINT UNSIGNED PRIMARY KEY,
    detail_revision CHAR(64) CHARACTER SET ascii NOT NULL,
    FOREIGN KEY (content_id) REFERENCES dwd_content_item(content_id)
);
