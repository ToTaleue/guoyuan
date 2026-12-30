package com.guoyuan.market.data;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabase;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.web.server.ResponseStatusException;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SourcePreviewTest {
    private static final String CSV = "a".repeat(64);
    private static final String XLSX = "b".repeat(64);
    private EmbeddedDatabase database;
    private SourceController sources;

    @BeforeEach
    void setup() throws Exception {
        database = new EmbeddedDatabaseBuilder().generateUniqueName(true).setType(EmbeddedDatabaseType.H2).build();
        var mysql = JdbcClient.create(database);
        mysql.sql("CREATE TABLE source_file (source_file_id CHAR(64), source_name VARCHAR(64), object_key VARCHAR(64), size_bytes BIGINT)").update();
        byte[] csv = "\uFEFFdate,value\n2026-04-30,12.5\n".getBytes(StandardCharsets.UTF_8);
        byte[] xlsx;
        try (var workbook = new XSSFWorkbook(); var bytes = new ByteArrayOutputStream()) {
            var sheet = workbook.createSheet("X01");
            sheet.createRow(0).createCell(0).setCellValue("value");
            sheet.createRow(1).createCell(1).setCellValue(7.5);
            workbook.write(bytes);
            xlsx = bytes.toByteArray();
        }
        mysql.sql("INSERT INTO source_file VALUES (:id, 'raw/sample.csv', 'csv', :size)").param("id", CSV).param("size", csv.length).update();
        mysql.sql("INSERT INTO source_file VALUES (:id, 'raw/sample.xlsx', 'xlsx', :size)").param("id", XLSX).param("size", xlsx.length).update();
        var s3 = mock(S3Client.class);
        when(s3.getObject(any(GetObjectRequest.class))).thenAnswer(call -> {
            GetObjectRequest request = call.getArgument(0);
            return new ResponseInputStream<>(GetObjectResponse.builder().build(), new ByteArrayInputStream(request.key().equals("csv") ? csv : xlsx));
        });
        sources = new SourceController(mysql, s3);
    }

    @AfterEach
    void teardown() { database.shutdown(); }

    @Test
    void sourcePreviewAndDownloadPreserveOriginalRows() throws Exception {
        assertThat(sources.source(CSV).name()).isEqualTo("raw/sample.csv");
        var preview = sources.preview(CSV, 2, null);
        assertThat(preview.header()).isEqualTo("date,value");
        assertThat(preview.rows().get(1).row()).isEqualTo(2);
        assertThat(preview.rows().get(1).cells().values()).containsExactly("2026-04-30,12.5");
        var sheet = sources.preview(XLSX, 2, "X01");
        assertThat(sheet.sheet()).isEqualTo("X01");
        assertThat(sheet.rows().get(1).cells()).containsEntry("B", "7.5");
        var download = sources.download(CSV);
        assertThat(download.getHeaders().getFirst("Content-Disposition")).contains("sample.csv");
        try (var input = download.getBody().getInputStream()) {
            assertThat(new String(input.readAllBytes(), StandardCharsets.UTF_8)).contains("2026-04-30,12.5");
        }
    }

    @Test
    void unavailableRowsAndInvalidIdentifiersAreRejected() {
        assertThatThrownBy(() -> sources.preview(CSV, 9, null)).isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
        assertThatThrownBy(() -> sources.preview(XLSX, 2, "missing")).isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
        assertThatThrownBy(() -> sources.source("' OR 1=1 --")).isInstanceOf(ResponseStatusException.class).hasMessageContaining("400");
        assertThatThrownBy(() -> sources.preview(CSV, 0, null)).isInstanceOf(ResponseStatusException.class).hasMessageContaining("400");
    }
}
