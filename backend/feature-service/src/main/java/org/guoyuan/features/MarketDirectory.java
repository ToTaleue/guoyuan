package org.guoyuan.features;

import java.io.IOException;
import java.math.BigInteger;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** One coherent task-one snapshot per query. Never assign, sort or cache surrogate IDs locally. */
@Component
final class MarketDirectory {
    private static final Pattern BATCH = Pattern.compile("[a-f0-9]{64}");
    private static final Pattern CODE = Pattern.compile("[A-Za-z0-9._-]{1,48}");
    private static final Pattern ID = Pattern.compile("[1-9][0-9]{0,19}");
    private final ObjectMapper mapper;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    private final HttpRequest request;

    MarketDirectory(ObjectMapper mapper, @Value("${guoyuan.data.url:http://data-service:18081}") URI base) {
        this.mapper = mapper;
        this.request = HttpRequest.newBuilder(base.resolve("/api/data/assets/summary"))
                .timeout(Duration.ofSeconds(6)).header("Accept", "application/json").GET().build();
    }

    record Asset(String id, String code, String measure, String unit, String assetClass) {}

    record Snapshot(String batchId, Map<String, Asset> byId, Map<String, Asset> byCode) {
        Asset resolve(String assetId, String windCode, String measure) {
            if (assetId == null && windCode == null || assetId != null && !validId(assetId)
                    || windCode != null && !CODE.matcher(windCode).matches())
                throw new IllegalArgumentException("Invalid asset identity");
            Asset asset = assetId != null ? byId.get(assetId) : byCode.get(windCode);
            if (asset == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown asset");
            if (windCode != null && !asset.code.equals(windCode)
                    || measure != null && !asset.measure.equals(measure))
                throw new IllegalArgumentException("Asset identifiers or measures disagree");
            return asset;
        }

        Asset verify(String code, String measure, String unit) {
            Asset asset = byCode.get(code);
            if (asset == null || !asset.measure.equals(measure) || unit != null && !asset.unit.equals(unit))
                throw new IllegalStateException("Stored feature does not match the ready asset directory");
            return asset;
        }
    }

    private static boolean validId(String id) {
        return ID.matcher(id).matches() && new BigInteger(id).bitLength() <= 64;
    }

    Snapshot current(String requested) {
        if (requested != null && !BATCH.matcher(requested).matches())
            throw new IllegalArgumentException("Invalid batchId");
        Snapshot snapshot;
        try {
            var response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) throw new IOException("No ready market batch");
            snapshot = parse(mapper.readTree(response.body()));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Directory request interrupted", e);
        } catch (IOException | RuntimeException e) {
            throw new IllegalStateException("Market directory unavailable", e);
        }
        if (requested != null && !snapshot.batchId.equals(requested))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Market batch has changed");
        return snapshot;
    }

    // /assets/summary obtains batchId and dim_asset rows from task one's AssetCatalog.
    static Snapshot parse(JsonNode summary) {
        JsonNode batch = summary.required("batchId");
        JsonNode assets = summary.required("assets");
        if (!batch.isString() || !BATCH.matcher(batch.asString()).matches() || !assets.isArray() || assets.isEmpty())
            throw new IllegalStateException("Invalid ready batch");
        Map<String, Asset> ids = new HashMap<>(), codes = new HashMap<>();
        for (var item : assets) {
            JsonNode row = item.required("asset");
            var asset = new Asset(row.required("assetId").asString(), row.required("windCode").asString(),
                    row.required("measure").asString(), row.required("unit").asString(),
                    row.path("assetClass").asString("").strip());
            if (!row.get("assetId").isString() || !validId(asset.id) || !CODE.matcher(asset.code).matches()
                    || !("close".equals(asset.measure) || "yield".equals(asset.measure)) || asset.unit.isBlank()
                    || ids.put(asset.id, asset) != null || codes.put(asset.code, asset) != null)
                throw new IllegalStateException("Inconsistent market dictionary");
        }
        return new Snapshot(batch.asString(), Map.copyOf(ids), Map.copyOf(codes));
    }
}
