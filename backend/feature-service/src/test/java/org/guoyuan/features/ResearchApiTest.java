package org.guoyuan.features;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class ResearchApiTest {
    @Test void readOnlyAggregateRefusesUnrelatedAndCorruptedData(@TempDir Path folder) throws Exception {
        var api = new ResearchApi(new ObjectMapper(), folder);
        var batch = "a".repeat(64);
        assertEquals(400, api.report("wrong").getStatusCode().value());
        assertEquals(Map.of("available", false), api.report(batch).getBody());
        var file = folder.resolve("research.json");
        Files.writeString(file, """
            {"version":"guoyuan-research-v1","batch_id":"%s","alerts":{},"allocation":{},"other":true}
            """.formatted(batch));
        var hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(file)));
        Files.writeString(folder.resolve("research.sha256"), hash);
        assertEquals(Map.of("available", false), api.report("b".repeat(64)).getBody());
        var data = (Map<?,?>) api.report(batch).getBody();
        assertEquals(true, data.get("available"));
        assertFalse(data.containsKey("other"));
        Files.writeString(file, "{}");
        assertEquals(503, api.report(batch).getStatusCode().value());
    }
}
