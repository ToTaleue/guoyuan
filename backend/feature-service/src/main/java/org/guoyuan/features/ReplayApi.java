package org.guoyuan.features;

import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class ReplayApi {
    private final Projection projection;

    private final Updates updates;

    ReplayApi(Projection projection, Updates updates) { this.projection = projection; this.updates = updates; }

    @GetMapping("/api/replay/latest")
    ResponseEntity<Map<String, Object>> latest() {
        try {
            if (updates.roundsEnabled()) updates.monitorRound();
            long round = updates.round();
            return ResponseEntity.ok(Map.of("assets", projection.replayLatest(), "round", round));
        } catch (IllegalStateException failure) {
            return ResponseEntity.status(503).build();
        }
    }
}
