package org.guoyuan.alerts;

import java.time.LocalDate;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@RestController
class AlertApi {
    private final Policy rule;
    private final Ledger ledger;
    private final StreamWorker worker;

    AlertApi(Policy rule, Ledger ledger, StreamWorker worker) {
        this.rule = rule;
        this.ledger = ledger;
        this.worker = worker;
    }

    record Status(String profile, String ruleVersion, String disabled, boolean example, boolean consuming,
                  boolean publishing, Ledger.Stats totals) {}
    record Report(Status status, Ledger.History history) {}

    @GetMapping("/alerts/status")
    Status status() {
        return new Status(rule.profile(), rule.version(), rule.disabled(), rule.example(), worker.consuming,
                worker.sending, ledger.stats());
    }

    @GetMapping("/alerts/recent")
    List<JsonNode> recentPublished(@RequestParam(required=false) Long round) {
        return round == null ? ledger.recentPublished() : ledger.recentPublished(round);
    }

    @GetMapping("/alerts")
    Report history(@RequestParam String batch, @RequestParam String asset, @RequestParam String measure,
                   @RequestParam(defaultValue="10") int limit,
                   @RequestParam(defaultValue="2300-01-01") LocalDate before) {
        if (!batch.matches("[0-9a-f]{64}") || !asset.matches("[A-Za-z0-9._-]{1,48}") ||
                !List.of("yield","close").contains(measure) || limit < 1 || limit > 100
                || before.getYear() < 1900 || before.isAfter(LocalDate.of(2300,1,1))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        return new Report(status(), ledger.history(batch,asset,measure,before.toString(),limit));
    }
}
