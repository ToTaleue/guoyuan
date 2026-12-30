package com.guoyuan.market.data;

import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/data/lineage")
class LineageController {
    private final WarehouseLineageService lineage;

    LineageController(WarehouseLineageService lineage) {
        this.lineage = lineage;
    }

    @GetMapping("/status")
    WarehouseLineageService.Status status() {
        return lineage.status();
    }

    @GetMapping("/tables/{table}")
    WarehouseLineageService.LineageGraph tableLineage(
            @PathVariable String table,
            @RequestParam(defaultValue = "false") boolean refresh) {
        return lineage.tableLineage(table, refresh);
    }

    @GetMapping("/entity")
    WarehouseLineageService.EntityDetail entityDetail(
            @RequestParam String type,
            @RequestParam String fqn,
            @RequestParam(defaultValue = "false") boolean refresh) {
        return lineage.entityDetail(type, fqn, refresh);
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ProblemDetail badRequest(IllegalArgumentException error) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, error.getMessage());
    }
}
