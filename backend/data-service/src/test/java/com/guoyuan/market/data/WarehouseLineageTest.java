package com.guoyuan.market.data;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabase;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import tools.jackson.databind.ObjectMapper;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class WarehouseLineageTest {

    private EmbeddedDatabase db;
    private HttpServer clickhouse;
    private MockMvc mvc;

    @BeforeEach
    void setUp() throws IOException {
        db = new EmbeddedDatabaseBuilder().generateUniqueName(true)
                .setType(EmbeddedDatabaseType.H2).addScript("historical-data.sql").build();
        clickhouse = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        clickhouse.createContext("/", exchange -> {
            String sql = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            String body;
            if (sql.contains("FROM system.columns")) {
                body = """
                        {"data":[
                          {"name":"asset_id","type":"UInt64"},
                          {"name":"trade_date","type":"Date32"},
                          {"name":"measure","type":"LowCardinality(String)"},
                          {"name":"value","type":"Decimal(24, 12)"},
                          {"name":"source_file_id","type":"FixedString(64)"},
                          {"name":"source_line","type":"UInt32"}
                        ]}
                        """;
            } else if (sql.contains("FROM current_feature_result")) {
                body = """
                        {"data":[
                          {"resultBatchId":"feat-batch-1","manifestKey":"features/feat-batch-1/manifest.json","publishedAt":"2026-12-30 12:00:00"}
                        ]}
                        """;
            } else {
                body = "{\"data\":[{\"totalRows\":12345}]}";
            }
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        clickhouse.start();

        S3Client archive = Mockito.mock(S3Client.class);
        when(archive.getObject(any(GetObjectRequest.class))).thenAnswer(invocation -> {
            GetObjectRequest req = invocation.getArgument(0);
            String payload;
            if (req.key().contains("features/")) {
                payload = "{\"models_sha256\":\"model-sha-1\",\"rule_version\":\"rule-v1\"}";
            } else {
                payload = """
                        {
                          "sources":[{"object_key":"raw/目标资产价格变量/沪深300.csv"}],
                          "facts":{"path":"dwd_asset_daily/dwd_asset_daily.parquet","bytes":4096,"rows":1000,"sha256":"abc123"},
                          "dictionary":{"path":"dwd_asset_daily/dim_asset.csv","bytes":512,"rows":39,"sha256":"def456"}
                        }
                        """;
            }
            return new ResponseInputStream<>(
                    GetObjectResponse.builder().build(),
                    AbortableInputStream.create(new ByteArrayInputStream(payload.getBytes(StandardCharsets.UTF_8)))
            );
        });

        var warehouse = new WarehouseQuery("http://127.0.0.1:" + clickhouse.getAddress().getPort(),
                "guoyuan_data", "guoyuan", "secret");
        var service = new WarehouseLineageService(JdbcClient.create(db), warehouse, archive, new ObjectMapper());
        mvc = MockMvcBuilders.standaloneSetup(new LineageController(service)).build();
    }

    @AfterEach
    void tearDown() {
        if (clickhouse != null) {
            clickhouse.stop(0);
        }
        if (db != null) {
            db.shutdown();
        }
    }

    @Test
    void buildsHistoryLineageGraphAndEntityDetailsWithoutOpenMetadata() throws Exception {
        mvc.perform(get("/api/data/lineage/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(true))
                .andExpect(jsonPath("$.source").value("warehouse"))
                .andExpect(jsonPath("$.featuresReady").value(true));

        mvc.perform(get("/api/data/lineage/tables/dwd_asset_daily"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.table").value("dwd_asset_daily"))
                .andExpect(jsonPath("$.rootId").value("guoyuan_clickhouse.default.guoyuan_data.dwd_asset_daily"))
                .andExpect(jsonPath("$.nodes.length()").value(5))
                .andExpect(jsonPath("$.edges.length()").value(5));

        mvc.perform(get("/api/data/lineage/entity")
                        .param("type", "table")
                        .param("fqn", "guoyuan_clickhouse.default.guoyuan_data.dwd_asset_daily"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.serviceType").value("ClickHouse"))
                .andExpect(jsonPath("$.columns.length()").value(6))
                .andExpect(jsonPath("$.columns[0].name").value("asset_id"))
                .andExpect(jsonPath("$.columns[0].dataType").value("BIGINT"));
    }

    @Test
    void buildsFlinkFeatureLineageAndRejectsInvalidTablesOrFqns() throws Exception {
        mvc.perform(get("/api/data/lineage/tables/dws_asset_daily_feature"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.table").value("dws_asset_daily_feature"))
                .andExpect(jsonPath("$.nodes.length()").value(14))
                .andExpect(jsonPath("$.edges.length()").value(15));

        mvc.perform(get("/api/data/lineage/tables/invalid_table"))
                .andExpect(status().isBadRequest());

        mvc.perform(get("/api/data/lineage/entity")
                        .param("type", "table")
                        .param("fqn", "foreign_service.db.secret"))
                .andExpect(status().isBadRequest());
    }
}
