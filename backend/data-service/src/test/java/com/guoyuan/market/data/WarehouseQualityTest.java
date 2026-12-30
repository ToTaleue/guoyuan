package com.guoyuan.market.data;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabase;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class WarehouseQualityTest {
    private static final String PRICE_BATCH = "a".repeat(64);
    private static final String CALENDAR_BATCH = "b".repeat(64);
    private static final String INDICATOR_BATCH = "c".repeat(64);
    private EmbeddedDatabase database;
    private JdbcClient mysql;
    private AssetCatalog catalog;
    private final WarehouseQuery warehouse = mock(WarehouseQuery.class);
    private final S3Client archive = mock(S3Client.class);
    private final ContentSearch search = mock(ContentSearch.class);
    @TempDir java.nio.file.Path folder;

    @BeforeEach
    void setUp() {
        database = new EmbeddedDatabaseBuilder().generateUniqueName(true).setType(EmbeddedDatabaseType.H2)
                .addScript("historical-data.sql").build();
        mysql = JdbcClient.create(database);
        catalog = new AssetCatalog(mysql);
        mysql.sql("ALTER TABLE ingest_batch ADD manifest_key VARCHAR(128)").update();
        mysql.sql("INSERT INTO ingest_batch VALUES (:batch, 'history-fixture', 'dwd_indicator_value', 'ready', CURRENT_TIMESTAMP, 'manifest')")
                .param("batch", INDICATOR_BATCH).update();
        mysql.sql("UPDATE ingest_batch SET manifest_key='manifest'").update();
        mysql.sql("CREATE TABLE ingest_result (batch_id CHAR(64), target_table VARCHAR(64), row_count BIGINT, status VARCHAR(16))").update();
        for (var item : Map.of(PRICE_BATCH, "dwd_asset_daily", CALENDAR_BATCH, "dwd_calendar_release", INDICATOR_BATCH, "dwd_indicator_value").entrySet()) {
            mysql.sql("INSERT INTO ingest_result VALUES (:batch, :name, 3, 'ready')")
                    .param("batch", item.getKey()).param("name", item.getValue()).update();
        }
        mysql.sql("CREATE TABLE dwd_content_item (source_type VARCHAR(32))").update();
        mysql.sql("INSERT INTO dwd_content_item VALUES ('news'), ('news'), ('x_post')").update();
        mysql.sql("CREATE TABLE dim_indicator (indicator_id BIGINT, indicator_code VARCHAR(32), name VARCHAR(32), frequency VARCHAR(8), unit VARCHAR(16))").update();
        mysql.sql("INSERT INTO dim_indicator VALUES (7, 'X01', 'fixture', 'monthly', '%')").update();
    }

    @AfterEach
    void tearDown() {
        database.shutdown();
    }

    @Test
    void qualityDistinguishesVerifiedMismatchAndMissingBaseline() throws Exception {
        var first = LocalDate.of(2026, 1, 1);
        var last = LocalDate.of(2026, 4, 30);
        when(warehouse.query(anyString(), eq(Map.of("batch", PRICE_BATCH)), eq(DataQualityController.HistoryRows.class)))
                .thenReturn(new DataQualityController.HistoryRows(java.util.List.of(new DataQualityController.HistoryStats(3, first, last, 0, 0, null, 0))));
        when(warehouse.query(anyString(), eq(Map.of("batch", CALENDAR_BATCH)), eq(DataQualityController.HistoryRows.class)))
                .thenReturn(new DataQualityController.HistoryRows(java.util.List.of(new DataQualityController.HistoryStats(3, first, last, 1, 0, 3L, 1))));
        when(warehouse.query(anyString(), eq(Map.of("batch", INDICATOR_BATCH)), eq(DataQualityController.HistoryRows.class)))
                .thenThrow(new RestClientException("fixture unavailable"));
        when(archive.getObject(any(GetObjectRequest.class))).thenAnswer(call -> new ResponseInputStream<>(GetObjectResponse.builder().build(),
                new ByteArrayInputStream("{\"facts\":{\"rows\":3},\"counts\":{\"rejected\":1}}".getBytes(StandardCharsets.UTF_8))));
        when(search.sourceCoverage()).thenReturn(Map.of("news", new ContentSearch.SourceCoverage(2, first, last, 2),
                "x_post", new ContentSearch.SourceCoverage(2, first, last, 0)));
        var manifest = folder.resolve("manifest.json");
        java.nio.file.Files.writeString(manifest, "{\"package_id\":\"fixture\",\"source_counts\":{\"news\":2,\"x_post\":1}}");
        var controller = new DataQualityController(mysql, catalog, warehouse, archive, search, JsonMapper.builder().build(), manifest.toString());
        var report = controller.report();
        assertThat(report.sources()).hasSize(7);
        var price = report.sources().get(0);
        assertThat(price.available()).isTrue();
        assertThat(price.checks()).contains(new DataQualityController.Check("warehouse_rows", "COMPLETENESS", 3L, 3L, "PASS"));
        assertThat(price.checks()).contains(new DataQualityController.Check("rejected", "COMPLETENESS", 1L, null, "OBSERVED"));
        assertThat(report.sources().get(1).available()).isFalse();
        assertThat(report.sources().get(2).checks()).contains(new DataQualityController.Check("duplicate_keys", "CONSISTENCY", 1L, 0L, "REVIEW"));
        assertThat(report.sources().get(3).lastDate()).isEqualTo(last);
        var posts = report.sources().get(4);
        assertThat(posts.lastDate()).isNull();
        assertThat(posts.checks()).contains(new DataQualityController.Check("search_rows", "CONSISTENCY", 2L, 1L, "REVIEW"));
        assertThat(controller.report()).isSameAs(report);
    }

    @Test
    void indicatorsAndDatasetCatalogExposeReadyBatchAndRejectInvalidRanges() {
        var controller = new IndicatorController(mysql, catalog, warehouse, "http://metadata.test");
        var date = LocalDate.of(2026, 4, 1);
        when(warehouse.query(anyString(), eq(Map.of("batch", INDICATOR_BATCH)), eq(IndicatorController.CoverageRows.class)))
                .thenReturn(new IndicatorController.CoverageRows(java.util.List.of(new IndicatorController.Coverage("7", date, date, 1))));
        assertThat(controller.indicators()).singleElement().satisfies(indicator -> {
            assertThat(indicator.code()).isEqualTo("X01");
            assertThat(indicator.coverage().rowCount()).isEqualTo(1);
        });
        var id = java.math.BigInteger.valueOf(7);
        when(warehouse.query(anyString(), eq(Map.of("id", id, "batch", INDICATOR_BATCH, "from", date, "through", date)), eq(IndicatorController.PointRows.class)))
                .thenReturn(new IndicatorController.PointRows(java.util.List.of(new IndicatorController.Point(date, new java.math.BigDecimal("1.5"), "fixture", "X01", 2, "B"))));
        var series = controller.observations(id, date, date.plusDays(1));
        assertThat(series.batchId()).isEqualTo(INDICATOR_BATCH);
        assertThat(series.points()).singleElement().satisfies(point -> assertThat(point.value()).isEqualByComparingTo("1.5"));
        assertThatThrownBy(() -> controller.observations(id, date, date)).isInstanceOf(ResponseStatusException.class).hasMessageContaining("400");
        assertThatThrownBy(() -> controller.observations(java.math.BigInteger.TEN, date, date.plusDays(1))).isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
        var datasets = new DatasetController(mysql, catalog, warehouse, "http://metadata.test").datasets();
        assertThat(datasets).hasSize(3);
        assertThat(datasets.getFirst().targets()).singleElement().satisfies(target -> assertThat(target.rowCount()).isEqualTo(3));
    }
}
