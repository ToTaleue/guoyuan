package org.guoyuan.features;

import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

@RestController
class ReplayApi {
    private final Projection projection;

    ReplayApi(Projection projection) { this.projection = projection; }

    @GetMapping("/api/replay/latest")
    ResponseEntity<Map<String, JsonNode>> latest() {
        try {
            return ResponseEntity.ok(Map.of("assets", projection.replayLatest()));
        } catch (IllegalStateException failure) {
            return ResponseEntity.status(503).build();
        }
    }
}
