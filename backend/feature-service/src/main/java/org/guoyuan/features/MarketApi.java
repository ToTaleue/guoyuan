package org.guoyuan.features;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/stream")
class MarketApi {
    record Health(ChainHealth.Broker kafka, ChainHealth.Job flink, boolean clickhouse, boolean redis,
                  Instant refreshedAt) {}

    private final Projection projection;
    private final Warehouse db;
    private final ChainHealth chain;

    MarketApi(Projection projection, Warehouse db, ChainHealth chain) {
        this.projection = projection;
        this.db = db;
        this.chain = chain;
    }

    @GetMapping("/health")
    Health health() {
        return new Health(chain.broker, chain.job, projection.warehouseUp, projection.redisUp,
                projection.lastRefresh);
    }

    @GetMapping("/latest")
    Projection.Snapshot latest() { return projection.marketLatest(); }

    List<JsonNode> states(String batch, LocalDate from, LocalDate to) {
        return db.states(batch, from, to);
    }

    ShockBreadth.Report shocks(MarketDirectory.Snapshot market, LocalDate from, LocalDate to) {
        return ShockBreadth.summarize(market, db.shockRows(market.batchId(), from, to), from);
    }

    @GetMapping("/importance")
    List<JsonNode> importance(@RequestParam String batch,
                              @RequestParam(defaultValue = "2299-12-31") LocalDate asOf) {
        return db.importance(batch, asOf);
    }

    @GetMapping("/groups")
    List<JsonNode> groups(@RequestParam String batch, @RequestParam(defaultValue = "120") int limit,
                          @RequestParam(defaultValue = "false") boolean votes,
                          @RequestParam(defaultValue = "2299-12-31") LocalDate before) {
        return db.groups(batch, limit, before, votes);
    }

    @GetMapping("/history")
    List<JsonNode> history(@RequestParam String batch, @RequestParam String asset, @RequestParam String measure,
                           @RequestParam(defaultValue = "120") int limit,
                           @RequestParam(defaultValue = "2299-12-31") LocalDate before) {
        return db.history(batch, asset, measure, limit, before);
    }

    @GetMapping("/events")
    List<JsonNode> events(@RequestParam String batch, @RequestParam(defaultValue = "") String asset,
                          @RequestParam(defaultValue = "") String eventType,
                          @RequestParam(defaultValue = "20") int limit,
                          @RequestParam(defaultValue = "2299-12-31") LocalDate before) {
        return db.events(batch, asset, limit, before, eventType);
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<?> invalid() {
        return ResponseEntity.badRequest().body(Map.of("error", "invalid feature request"));
    }

    @ExceptionHandler(IllegalStateException.class)
    ResponseEntity<?> unavailable() {
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", "warehouse unavailable"));
    }
}
