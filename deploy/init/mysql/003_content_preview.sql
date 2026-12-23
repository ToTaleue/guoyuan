CREATE TABLE IF NOT EXISTS content_source_excerpt (
    content_id BIGINT UNSIGNED PRIMARY KEY,
    detail_revision CHAR(64) CHARACTER SET ascii NOT NULL,
    excerpt VARCHAR(160) NOT NULL,
    FOREIGN KEY (content_id) REFERENCES dwd_content_item(content_id) ON DELETE CASCADE
);
