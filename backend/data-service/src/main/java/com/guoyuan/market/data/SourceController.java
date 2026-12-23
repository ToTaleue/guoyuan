package com.guoyuan.market.data;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

import jakarta.annotation.PreDestroy;
import org.apache.poi.openxml4j.opc.OPCPackage;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.util.XMLHelper;
import org.apache.poi.xssf.eventusermodel.XSSFReader;
import org.apache.poi.xssf.eventusermodel.XSSFSheetXMLHandler;
import org.apache.poi.xssf.usermodel.XSSFComment;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.InputStreamResource;
import org.springframework.dao.DataAccessException;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;

@RestController
@RequestMapping("/api/data/sources")
class SourceController {
    private static final int CONTEXT_ROWS = 5;
    private static final long MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
    private final JdbcClient mysql;
    private final S3Client archive;

    SourceController(JdbcClient mysql, @Value("${guoyuan.archive.endpoint}") String endpoint,
                     @Value("${guoyuan.archive.access-key}") String accessKey,
                     @Value("${guoyuan.archive.secret-key}") String secretKey) {
        this.mysql = mysql;
        this.archive = S3Client.builder().endpointOverride(URI.create(endpoint)).region(Region.US_EAST_1)
                .forcePathStyle(true).credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create(accessKey, secretKey)))
                .overrideConfiguration(config -> config.apiCallTimeout(Duration.ofSeconds(30)))
                .build();
    }

    @PreDestroy
    void close() {
        archive.close();
    }

    private ArchivedFile find(String sourceId) {
        if (!sourceId.matches("[0-9a-f]{64}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid source identifier");
        }
        return mysql.sql("SELECT source_file_id, source_name, object_key, size_bytes FROM source_file WHERE source_file_id = :id")
                .param("id", sourceId).query((row, index) -> new ArchivedFile(row.getString("source_file_id"),
                        row.getString("source_name"), row.getString("object_key"), row.getLong("size_bytes")))
                .optional().orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Source not found"));
    }

    private InputStream open(ArchivedFile file) {
        return archive.getObject(GetObjectRequest.builder().bucket("guoyuan-ods").key(file.objectKey()).build());
    }

    @GetMapping("/{sourceId}")
    Source source(@PathVariable String sourceId) {
        var file = find(sourceId);
        return new Source(file.sourceId(), file.name(), file.sizeBytes());
    }

    @GetMapping("/{sourceId}/download")
    ResponseEntity<InputStreamResource> download(@PathVariable String sourceId) {
        var file = find(sourceId);
        var filename = file.name().substring(file.name().lastIndexOf('/') + 1);
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_OCTET_STREAM).contentLength(file.sizeBytes())
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                        .filename(filename, StandardCharsets.UTF_8).build().toString())
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(new InputStreamResource(open(file)));
    }

    @GetMapping("/{sourceId}/preview")
    Preview preview(@PathVariable String sourceId, @RequestParam(defaultValue = "1") int row,
                    @RequestParam(required = false) String sheet) {
        if (row < 1 || row > 1_048_576) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid source row");
        }
        var file = find(sourceId);
        if (file.sizeBytes() > MAX_PREVIEW_BYTES) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Source is too large for online preview");
        }
        String name = file.name().toLowerCase(Locale.ROOT);
        if (!name.endsWith(".csv") && !name.endsWith(".xlsx")) {
            throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Preview supports CSV and XLSX");
        }
        try (var input = open(file)) {
            return name.endsWith(".csv") ? csvPreview(input, row) : workbookPreview(input, sheet, row);
        } catch (ResponseStatusException error) {
            throw error;
        } catch (Exception error) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Source preview could not be read", error);
        }
    }

    private static Preview csvPreview(InputStream input, int target) throws IOException {
        var rows = new ArrayList<PreviewRow>();
        var reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8));
        String header = reader.readLine();
        if (header != null) header = header.replaceFirst("^\\uFEFF", "");
        if (target - CONTEXT_ROWS <= 1 && header != null) rows.add(new PreviewRow(1, Map.of("原文", header)));
        for (int row = 2; row <= target + CONTEXT_ROWS; row++) {
            String line = reader.readLine();
            if (line == null) break;
            if (row >= target - CONTEXT_ROWS) rows.add(new PreviewRow(row, Map.of("原文", line)));
        }
        return checkedPreview(null, header, rows, target);
    }

    private static Preview workbookPreview(InputStream input, String requestedSheet, int target) throws Exception {
        try (var workbook = OPCPackage.open(input)) {
            var reader = new XSSFReader(workbook);
            var sheets = (XSSFReader.SheetIterator) reader.getSheetsData();
            while (sheets.hasNext()) {
                try (var stream = sheets.next()) {
                    String sheet = sheets.getSheetName();
                    if (requestedSheet != null && !sheet.equals(requestedSheet)) continue;
                    var rows = new ArrayList<PreviewRow>();
                    var handler = new XSSFSheetXMLHandler.SheetContentsHandler() {
                        private Map<String, String> cells;

                        public void startRow(int rowNum) {
                            if (rowNum + 1 > target + CONTEXT_ROWS) throw new PreviewComplete();
                            cells = new TreeMap<>();
                        }

                        public void cell(String reference, String value, XSSFComment comment) {
                            if (reference != null) cells.put(reference.replaceAll("[0-9]+$", ""), value);
                        }

                        public void endRow(int rowNum) {
                            if (rowNum + 1 >= target - CONTEXT_ROWS) rows.add(new PreviewRow(rowNum + 1, cells));
                        }
                    };
                    var parser = XMLHelper.newXMLReader();
                    parser.setContentHandler(new XSSFSheetXMLHandler(reader.getStylesTable(), reader.getSharedStringsTable(),
                            handler, new DataFormatter(Locale.ROOT), false));
                    try {
                        parser.parse(new InputSource(stream));
                    } catch (PreviewComplete complete) {
                        // The selected row and its neighboring rows have been read.
                    } catch (SAXException error) {
                        if (!(error.getCause() instanceof PreviewComplete)) throw error;
                    }
                    return checkedPreview(sheet, null, rows, target);
                }
            }
        }
        throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Source worksheet not found");
    }

    private static Preview checkedPreview(String sheet, String header, List<PreviewRow> rows, int target) {
        if (rows.stream().noneMatch(row -> row.row() == target)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Source row not found");
        }
        return new Preview(sheet, header, rows);
    }

    @ExceptionHandler({DataAccessException.class, SdkException.class})
    ProblemDetail unavailable() {
        return ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, "Source archive is unavailable");
    }

    private static class PreviewComplete extends RuntimeException {}
    private record ArchivedFile(String sourceId, String name, String objectKey, long sizeBytes) {}
    record Source(String sourceId, String name, long sizeBytes) {}
    record PreviewRow(int row, Map<String, String> cells) {}
    record Preview(String sheet, String header, List<PreviewRow> rows) {}
}
