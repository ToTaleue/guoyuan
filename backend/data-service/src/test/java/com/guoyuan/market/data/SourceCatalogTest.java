package com.guoyuan.market.data;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import tools.jackson.databind.ObjectMapper;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class SourceCatalogTest {
    @Test
    void historicalCacheUsesReadyBatchAndContentUsesShortRefreshCache() throws Exception {
        var database = new EmbeddedDatabaseBuilder().generateUniqueName(true)
                .setType(EmbeddedDatabaseType.H2).build();
        try {
            var mysql = JdbcClient.create(database);
            mysql.sql("CREATE TABLE ingest_batch(batch_id VARCHAR(64), manifest_key VARCHAR(64))").update();
            mysql.sql("CREATE TABLE dwd_content_item(source_file_id VARCHAR(64), content_id BIGINT, source_type VARCHAR(20), content_date DATE)").update();
            mysql.sql("CREATE TABLE source_file(source_file_id VARCHAR(64), source_name VARCHAR(64))").update();
            for (String id : List.of("prices", "indicators", "calendar", "replacement")) {
                mysql.sql("INSERT INTO ingest_batch VALUES (:id, :id)").param("id", id).update();
            }
            var catalog = mock(AssetCatalog.class);
            when(catalog.readyBatch("dwd_asset_daily"))
                    .thenReturn(Optional.of("prices"), Optional.of("prices"), Optional.of("prices"),
                            Optional.of("prices"), Optional.of("prices"), Optional.of("replacement"));
            when(catalog.readyBatch("dwd_indicator_value")).thenReturn(Optional.of("indicators"));
            when(catalog.readyBatch("dwd_calendar_release")).thenReturn(Optional.of("calendar"));
            var warehouse = mock(WarehouseQuery.class);
            when(warehouse.query(anyString(), anyMap(), eq(SourceCatalogController.SheetRows.class)))
                    .thenReturn(new SourceCatalogController.SheetRows(List.of()));
            var archive = mock(S3Client.class);
            when(archive.getObject(any(GetObjectRequest.class))).thenAnswer(call -> {
                var key = ((GetObjectRequest) call.getArgument(0)).key();
                var payload = "{\"sources\":[{\"sha256\":\"" + key + "\",\"source_name\":\"" + key + "\"}]}";
                return new ResponseInputStream<>(GetObjectResponse.builder().build(),
                        new ByteArrayInputStream(payload.getBytes(StandardCharsets.UTF_8)));
            });
            var nowNanos = new AtomicLong(0);
            var controller = new SourceCatalogController(mysql, catalog, warehouse, archive, new ObjectMapper(),
                    Duration.ofSeconds(30), Duration.ofSeconds(120), nowNanos::get, Runnable::run);

            assertEquals(3, controller.files().size());
            assertEquals("prices", controller.files().getFirst().sourceId());

            // Within the 30s refresh window, content catalog stays cached.
            mysql.sql("INSERT INTO source_file VALUES ('news', 'daily news')").update();
            mysql.sql("INSERT INTO dwd_content_item VALUES ('news', 1, 'news', DATE '2026-12-01')").update();
            nowNanos.addAndGet(Duration.ofSeconds(10).toNanos());
            assertEquals(3, controller.files().size());

            // Past 30s refreshAfterWrite, the call triggers refresh and the refreshed value becomes visible.
            nowNanos.addAndGet(Duration.ofSeconds(21).toNanos());
            controller.files();
            assertEquals(4, controller.files().size());
            verify(warehouse, times(3)).query(anyString(), anyMap(), eq(SourceCatalogController.SheetRows.class));

            // Past 120s expireAfterWrite, reload happens synchronously and historical batch switch takes effect.
            mysql.sql("INSERT INTO source_file VALUES ('report', 'macro report')").update();
            mysql.sql("INSERT INTO dwd_content_item VALUES ('report', 2, 'research_report', DATE '2026-12-02')").update();
            nowNanos.addAndGet(Duration.ofSeconds(121).toNanos());
            var latest = controller.files();
            assertEquals(5, latest.size());
            assertEquals("replacement", latest.getFirst().sourceId());
            verify(warehouse, times(4)).query(anyString(), anyMap(), eq(SourceCatalogController.SheetRows.class));
        } finally {
            database.shutdown();
        }
    }
}
