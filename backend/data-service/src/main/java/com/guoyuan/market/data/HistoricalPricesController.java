package com.guoyuan.market.data;

import java.math.BigInteger;
import java.net.URI;
import java.time.Duration;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.graphql.data.method.annotation.QueryMapping;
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
    private final Cache<String, MarketSummary> summaries = Caffeine.newBuilder()
            .maximumSize(4).expireAfterWrite(Duration.ofMinutes(10)).build();
    private final Cache<DailyKey, DailySeries> series = Caffeine.newBuilder()
            .maximumWeight(100_000)
            .weigher((DailyKey key, DailySeries value) -> Math.max(1, value.points().size()))
            .expireAfterWrite(Duration.ofMinutes(10)).build();

    HistoricalPricesController(AssetCatalog assets, DailyPrices prices,
                               @Value("${guoyuan.openmetadata.base-url}") String openMetadataUrl) {
        this.assets = assets;
        this.prices = prices;
        this.lineageUrl = URI.create(openMetadataUrl).resolve(LINEAGE_PATH);
    }

    @GetMapping
    @QueryMapping
    List<AssetCatalog.Asset> assets() {
        readyDailyBatch();
        return assets.list();
    }

    @GetMapping("/summary")
    MarketSummary summary() {
        return summaries.get(readyDailyBatch(), batchId -> {
            var recent = prices.recent(batchId);
            var items = assets.list().stream()
                    .map(asset -> new AssetSummary(asset, recent.getOrDefault(
                            new DailyPrices.AssetMeasure(asset.assetId(), asset.measure()), List.of())))
                    .filter(item -> !item.points().isEmpty())
                    .toList();
            return new MarketSummary(batchId, lineageUrl, items);
        });
    }

    @GetMapping("/{assetId}/daily")
    DailySeries daily(@PathVariable BigInteger assetId,
                      @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
                      @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to,
                      @RequestParam(required = false) String batchId) {
        if (assetId.signum() <= 0 || assetId.compareTo(MAX_ASSET_ID) > 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "assetId must be a positive UInt64");
        }
        if (from != null || to != null) {
            validateRange(from, to);
        }

        String readyBatch = readyDailyBatch();
        if (batchId != null && !batchId.equals(readyBatch)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Historical data batch has changed");
        }
        return series.get(new DailyKey(readyBatch, assetId, from, to), this::loadDaily);
    }

    private DailySeries loadDaily(DailyKey key) {
        var assetId = key.assetId();
        var batchId = key.batchId();
        var from = key.from();
        var to = key.to();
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
                List.copyOf(prices.between(asset, batchId, from, to)), lineageUrl, batchId);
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

    record AssetSummary(AssetCatalog.Asset asset, List<DailyPrices.SummaryPoint> points) {
    }

    record MarketSummary(String batchId, URI lineageUrl, List<AssetSummary> assets) {
    }

    record DailyKey(String batchId, BigInteger assetId, LocalDate from, LocalDate to) {
    }

    record DailySeries(String assetId, String measure, String unit, LocalDate from, LocalDate to,
                       List<DailyPrices.Point> points, URI lineageUrl, String batchId) {
    }
}
