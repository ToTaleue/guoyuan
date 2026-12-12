package org.guoyuan.alerts;

import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class AlertApiTest {
    private final String batch = "a".repeat(64);
    private final LocalDate before = LocalDate.of(2025, 4, 7);
    private final Policy off = Policy.disabled("no_rule");
    private final Ledger.Stats counts = new Ledger.Stats(0,0,0);
    private final Ledger ledger = new Ledger(null,null, off, new ObjectMapper()) {
        @Override Stats stats() { return counts; }
        @Override History history(String id, String code, String measure, String day, int limit) {
            assertEquals(batch, id);
            assertEquals("000300.SH", code);
            assertEquals("close", measure);
            assertEquals(before.toString(), day);
            assertEquals(100, limit);
            return new History(List.of(), List.of(), List.of(), List.of());
        }
    };
    private final StreamWorker worker = new StreamWorker(ledger, off, new ObjectMapper());
    private final AlertApi api = new AlertApi(off, ledger, worker);

    @Test void missingRuleDoesNotStartConsumers() throws InterruptedException {
        worker.start();
        try {
            var report = api.history(batch,"000300.SH","close",100,before);
            assertEquals("no_rule", report.status().disabled());
            assertFalse(report.status().consuming());
            assertFalse(report.status().publishing());
            assertEquals(counts, report.status().totals());
            assertTrue(report.history().overview().isEmpty());
        } finally { worker.stop(); }
    }

    @Test void rejectBadKeysLimitsAndCursorsBeforeQuerying() {
        for (String bad : List.of("","A/B", "A?".repeat(24), "a".repeat(49))) {
            badRequest(batch, bad, "close", 1, before);
        }
        badRequest("A".repeat(64),"A","yield",1,before);
        badRequest(batch,"A","return",1,before);
        for (int n : new int[]{-1,0,101}) badRequest(batch,"A","close",n,before);
        badRequest(batch,"A","close",1,LocalDate.of(1899,12,31));
        badRequest(batch,"A","close",1,LocalDate.of(2300,1,2));
    }

    private void badRequest(String id, String code, String measure, int limit, LocalDate day) {
        var ex = assertThrows(ResponseStatusException.class, () -> api.history(id,code,measure,limit,day));
        assertEquals(400, ex.getStatusCode().value());
    }
}
