CREATE TABLE ingest_package (
    package_id VARCHAR(64) PRIMARY KEY,
    status VARCHAR(16) NOT NULL
);
CREATE TABLE ingest_batch (
    batch_id CHAR(64) PRIMARY KEY,
    package_id VARCHAR(64) NOT NULL,
    dataset VARCHAR(64) NOT NULL,
    status VARCHAR(16) NOT NULL,
    ready_at TIMESTAMP
);
CREATE TABLE dim_asset (
    asset_id BIGINT PRIMARY KEY,
    wind_code VARCHAR(32),
    name VARCHAR(64),
    asset_class VARCHAR(32),
    measure VARCHAR(32),
    unit VARCHAR(32),
    start_date DATE,
    end_date DATE
);
CREATE TABLE dim_indicator_definition (
    series_id BIGINT PRIMARY KEY,
    name VARCHAR(64),
    unit VARCHAR(32),
    category VARCHAR(32)
);

INSERT INTO ingest_package VALUES ('history-fixture', 'ready');
INSERT INTO ingest_batch VALUES
    (REPEAT('a', 64), 'history-fixture', 'dwd_asset_daily', 'ready', TIMESTAMP '2026-05-01 08:00:00'),
    (REPEAT('b', 64), 'history-fixture', 'dwd_calendar_release', 'ready', TIMESTAMP '2026-05-01 08:00:00');
INSERT INTO dim_asset VALUES
    (1, '000300.SH', '沪深300', 'equity', 'close', 'index_points', DATE '2025-01-02', DATE '2026-04-30');
INSERT INTO dim_indicator_definition VALUES (101, '消费者价格指数', '%', '物价');
