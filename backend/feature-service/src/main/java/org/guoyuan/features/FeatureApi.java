package org.guoyuan.features;

import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.HandlerMapping;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** JWT is checked by the existing gateway. Its private listener is not published to the host. */
@RestController
@RequestMapping("/api/features/v1")
class FeatureApi {
    private static final LocalDate END = LocalDate.of(2300, 1, 1);
    private static final Map<String, Set<String>> PARAMETERS = Map.ofEntries(
            Map.entry("health", Set.of()), Map.entry("catalog", Set.of()),
            Map.entry("latest", Set.of("batchId")), Map.entry("research", Set.of("batchId")),
            Map.entry("importance", Set.of("batchId", "asOf")),
            Map.entry("history", Set.of("batchId", "assetId", "windCode", "measure", "tradeDate", "limit", "before")),
            Map.entry("states", Set.of("batchId", "from", "to")),
            Map.entry("shocks", Set.of("batchId", "from", "to")),
            Map.entry("groups", Set.of("batchId", "votes", "tradeDate", "limit", "before")),
            Map.entry("events", Set.of("batchId", "assetId", "windCode", "measure", "tradeDate", "limit", "before",
                    "eventType")),
            Map.entry("alerts", Set.of("batchId", "assetId", "windCode", "measure", "limit", "before")));

    private final int port;
    private final ObjectMapper json;
    private final MarketDirectory directory;
    private final MarketApi stream;
    private final AlertBridge alerts;
    private final ResearchApi research;

    FeatureApi(@Value("${guoyuan.features.port:0}") int port, ObjectMapper json, MarketDirectory directory,
               MarketApi stream, AlertBridge alerts, ResearchApi research) {
        this.port = port;
        this.json = json;
        this.directory = directory;
        this.stream = stream;
        this.alerts = alerts;
        this.research = research;
    }

    @ModelAttribute
    void validateRequest(HttpServletRequest request) {
        if (port == 0 || request.getLocalPort() != port)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        String path = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE).toString();
        var allowed = PARAMETERS.get(path.substring(path.lastIndexOf('/') + 1));
        // In particular an obsolete asset=... must never silently broaden an event query.
        request.getParameterMap().forEach((key, values) -> {
            if (!allowed.contains(key) || values.length != 1 || values[0].isBlank())
                throw new IllegalArgumentException("Unexpected, empty or repeated parameter");
        });
    }

    @GetMapping("/health")
    MarketApi.Health health() { return stream.health(); }

    @GetMapping("/latest")
    JsonNode latest(@RequestParam(required = false) String batchId) {
        var market = directory.current(batchId);
        var snapshot = stream.latest();
        var result = json.createObjectNode().put("batchId", market.batchId()).put("source", snapshot.source());
        var assets = result.putArray("assets");
        for (JsonNode row : snapshot.assets()) {
            if (market.batchId().equals(row.required("batch_id").asString()) && !row.path("simulated").asBoolean(false))
                assets.add(FeaturePayload.convert(row, market));
        }
        if (assets.isEmpty()) throw new IllegalStateException("No projection for the ready batch");
        return result;
    }

    @GetMapping("/history")
    JsonNode history(@RequestParam String batchId, @RequestParam(required = false) String assetId,
                     @RequestParam(required = false) String windCode, @RequestParam String measure,
                     @RequestParam(required = false) LocalDate tradeDate,
                     @RequestParam(required = false) LocalDate before,
                     @RequestParam(defaultValue = "120") int limit) {
        var market = directory.current(batchId);
        var asset = market.resolve(assetId, windCode, measure);
        var page = page(tradeDate, before, limit, 600);
        return rows(stream.history(batchId, asset.code(), asset.measure(), page.limit, page.before), market, tradeDate);
    }

    @GetMapping("/states")
    JsonNode states(@RequestParam String batchId, @RequestParam LocalDate from, @RequestParam LocalDate to) {
        var market = directory.current(batchId);
        return rows(stream.states(batchId, from, to), market, null);
    }

    @GetMapping("/shocks")
    ShockBreadth.Report shocks(@RequestParam String batchId, @RequestParam LocalDate from, @RequestParam LocalDate to) {
        return stream.shocks(directory.current(batchId), from, to);
    }

    @GetMapping("/importance")
    JsonNode importance(@RequestParam String batchId,
                        @RequestParam(defaultValue = "2299-12-31") LocalDate asOf) {
        var market = directory.current(batchId);
        return rows(stream.importance(batchId, asOf), market, null);
    }

    @GetMapping("/groups")
    JsonNode groups(@RequestParam String batchId, @RequestParam(defaultValue = "false") boolean votes,
                    @RequestParam(required = false) LocalDate tradeDate,
                    @RequestParam(required = false) LocalDate before,
                    @RequestParam(defaultValue = "120") int limit) {
        var market = directory.current(batchId);
        var page = page(tradeDate, before, limit, 600);
        return rows(stream.groups(batchId, page.limit, votes, page.before), market, tradeDate);
    }

    @GetMapping("/events")
    JsonNode events(@RequestParam String batchId, @RequestParam(required = false) String assetId,
                    @RequestParam(required = false) String windCode, @RequestParam(required = false) String measure,
                    @RequestParam(required = false) LocalDate tradeDate,
                    @RequestParam(required = false) LocalDate before,
                    @RequestParam(defaultValue = "") String eventType,
                    @RequestParam(defaultValue = "20") int limit) {
        var market = directory.current(batchId);
        String code = assetId == null && windCode == null && measure == null ? ""
                : market.resolve(assetId, windCode, measure).code();
        var page = page(tradeDate, before, limit, 100);
        return rows(stream.events(batchId, code, eventType, page.limit, page.before), market, tradeDate);
    }

    @GetMapping("/catalog")
    JsonNode catalog() { return body(alerts.catalog(), null); }

    @GetMapping("/alerts")
    JsonNode alerts(@RequestParam String batchId, @RequestParam(required = false) String assetId,
                    @RequestParam(required = false) String windCode, @RequestParam String measure,
                    @RequestParam(defaultValue = "10") int limit,
                    @RequestParam(defaultValue = "2300-01-01") LocalDate before) {
        var market = directory.current(batchId);
        var asset = market.resolve(assetId, windCode, measure);
        return body(alerts.alerts(batchId, asset.code(), measure, limit, before), market);
    }

    @GetMapping("/research")
    JsonNode research(@RequestParam String batchId) {
        var market = directory.current(batchId);
        return body(research.report(batchId), market);
    }

    private JsonNode body(ResponseEntity<?> response, MarketDirectory.Snapshot market) {
        if (response.getStatusCode().value() == 400) throw new IllegalArgumentException("Invalid query");
        if (!response.getStatusCode().is2xxSuccessful()) throw new IllegalStateException("Feature source unavailable");
        return FeaturePayload.convert(json.valueToTree(response.getBody()), market);
    }

    private record Page(int limit, LocalDate before) {}
    private static Page page(LocalDate date, LocalDate before, int limit, int maximum) {
        if (limit < 1 || limit > maximum || date != null && (before != null || date.getYear() < 1900
                || !date.isBefore(END))) throw new IllegalArgumentException("Invalid range");
        return date == null ? new Page(limit, before == null ? END : before) : new Page(1, date.plusDays(1));
    }

    private JsonNode rows(List<JsonNode> rows, MarketDirectory.Snapshot market, LocalDate date) {
        var result = json.createArrayNode();
        for (var row : rows) {
            // An exact date on a holiday must never inherit the prior session or the last event day.
            if (date == null || date.toString().equals(row.required("trade_date").asString()))
                result.add(FeaturePayload.convert(row, market));
        }
        return result;
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<?> invalid() {
        return ResponseEntity.badRequest().body(Map.of("error", "invalid feature request"));
    }

    @ExceptionHandler(IllegalStateException.class)
    ResponseEntity<?> unavailable() {
        return ResponseEntity.status(503).body(Map.of("error", "feature source or market directory unavailable"));
    }
}
