package org.guoyuan.features;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Map;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

/** Only the offline aggregate file is mounted. No research outcome is sent to Flink. */
@RestController
class ResearchApi {
    private final ObjectMapper json;
    private final Path folder;

    @Autowired
    ResearchApi(ObjectMapper json) { this(json, Path.of("/research")); }
    ResearchApi(ObjectMapper json, Path folder) { this.json = json; this.folder = folder; }

    @GetMapping("/api/stream/research")
    ResponseEntity<?> report(@RequestParam String batch) {
        if (!batch.matches("[a-f0-9]{64}")) return ResponseEntity.badRequest().body(Map.of("error", "invalid batch"));
        var file = folder.resolve("research.json");
        var missing = ResponseEntity.ok(Map.of("available", false));
        if (Files.notExists(file)) return missing;
        try {
            if (Files.size(file) > 2_000_000) throw new IllegalArgumentException();
            byte[] bytes = Files.readAllBytes(file);
            var hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
            if (!Files.readString(folder.resolve("research.sha256")).strip().equals(hash))
                throw new IllegalArgumentException();
            var data = json.readTree(bytes);
            if (!batch.equals(data.required("batch_id").asString())) return missing;
            if (!"guoyuan-research-v1".equals(data.required("version").asString()))
                throw new IllegalArgumentException();
            return ResponseEntity.ok(Map.of("available", true, "checksum", hash, "version", data.get("version"),
                    "batch_id", batch, "allocation", data.required("allocation"), "alerts", data.required("alerts")));
        } catch (Exception ex) {
            return ResponseEntity.status(503).body(Map.of("error", "invalid research artifact"));
        }
    }
}
