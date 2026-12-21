package com.guoyuan.market.data;

import java.math.BigInteger;
import java.net.URI;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/data/assets")
class HistoricalPricesController {

    private static final LocalDate FIRST_SUPPORTED_DATE = LocalDate.of(1900, 1, 1);
    private static final LocalDate EXCLUSIVE_DATE_LIMIT = LocalDate.of(2300, 1, 1);
    private static final BigInteger MAX_ASSET_ID = BigInteger.ONE.shiftLeft(64).subtract(BigInteger.ONE);
    private static final int MAX_RANGE_DAYS = 366;
    private static final String LINEAGE_PATH = "/table/guoyuan_clickhouse.default.guoyuan_data.dwd_asset_daily/lineage";

    private final AssetCatalog assets;
    private final DailyPrices prices;
    private final URI lineageUrl;

    HistoricalPricesController(AssetCatalog assets, DailyPrices prices,
                               @Value("${guoyuan.openmetadata.base-url}") String openMetadataUrl) {
        this.assets = assets;
        this.prices = prices;
        this.lineageUrl = URI.create(openMetadataUrl).resolve(LINEAGE_PATH);
    }

    @GetMapping
    List<AssetCatalog.Asset> assets() {
        readyDailyBatch();
        return assets.list();
    }

    @GetMapping("/{assetId}/daily")
    DailySeries daily(@PathVariable BigInteger assetId,
                      @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
                      @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
        if (assetId.signum() <= 0 || assetId.compareTo(MAX_ASSET_ID) > 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "assetId must be a positive UInt64");
        }
        if (from != null || to != null) {
            validateRange(from, to);
        }

        String batchId = readyDailyBatch();
        var asset = assets.find(assetId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "Asset does not exist"));
        if (from == null) {
            to = prices.latestDate(asset, batchId).orElse(asset.endDate()).plusDays(1);
            from = to.minusYears(1);
            if (from.isBefore(FIRST_SUPPORTED_DATE)) {
                from = FIRST_SUPPORTED_DATE;
            }
        }
        return new DailySeries(asset.assetId(), asset.measure(), asset.unit(), from, to,
                prices.between(asset, batchId, from, to), lineageUrl, batchId);
    }

    private String readyDailyBatch() {
        return assets.readyDailyBatch().orElseThrow(() ->
                new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Historical data package is not ready"));
    }

    private static void validateRange(LocalDate from, LocalDate to) {
        if (from == null || to == null || from.isBefore(FIRST_SUPPORTED_DATE) || to.isAfter(EXCLUSIVE_DATE_LIMIT)
                || !from.isBefore(to) || ChronoUnit.DAYS.between(from, to) > MAX_RANGE_DAYS) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Supply both from and to with 1 to 366 days in [1900-01-01, 2300-01-01)");
        }
    }

    @ExceptionHandler({DataAccessException.class, RestClientException.class})
    ProblemDetail warehouseUnavailable() {
        return ProblemDetail.forStatusAndDetail(
                HttpStatus.SERVICE_UNAVAILABLE, "Historical data warehouse is unavailable");
    }

    record DailySeries(String assetId, String measure, String unit, LocalDate from, LocalDate to,
                       List<DailyPrices.Point> points, URI lineageUrl, String batchId) {
    }
}
