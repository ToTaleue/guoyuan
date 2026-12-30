package org.guoyuan.features;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.JsonNodeFactory;
import tools.jackson.databind.node.ObjectNode;

/** Public field names only. Stored identifiers, timestamps and enum values are never case-converted. */
final class FeaturePayload {
    private static final Pattern WORD = Pattern.compile("_([a-z0-9])");
    private static final JsonNodeFactory JSON = JsonNodeFactory.instance;

    private FeaturePayload() {}

    static String field(String key) {
        if (!key.contains("_")) return key;
        return WORD.matcher(key).replaceAll(m -> m.group(1).toUpperCase(java.util.Locale.ROOT));
    }

    static JsonNode convert(JsonNode value, MarketDirectory.Snapshot market) {
        if (value.isArray()) {
            var result = JSON.arrayNode();
            for (var child : value) result.add(convert(child, market));
            return result;
        }
        if (!value.isObject()) return value;
        var row = JSON.objectNode();
        for (var entry : value.properties()) {
            String name = field(entry.getKey());
            if (row.has(name)) throw new IllegalStateException("Ambiguous feature field");
            row.set(name, convert(entry.getValue(), market));
        }
        if (row.has("versionId") && row.has("definition")) {
            // The immutable definition and checksum retain the original feature key.
            String key = row.get("definition").required("key").asString();
            String version = row.get("versionId").asString();
            if (version.endsWith("/volatility-risk-v1")) row.putNull("apiField");
            else if (version.equals("guoyuan-events-v1") && !key.equals("anomaly_z_20"))
                row.put("apiField", "eventTypes");
            else row.put("apiField", field(key));
        }
        if (market == null) return row;
        if (row.hasNonNull("writtenAt")) {
            // ClickHouse written_at is DateTime64(3, 'UTC'), independent of source availability.
            String timestamp = row.get("writtenAt").asString();
            row.put("writtenAt", LocalDateTime.parse(timestamp.replace(' ', 'T')).toInstant(ZoneOffset.UTC).toString());
        }
        if (row.has("batchId") && !market.batchId().equals(row.get("batchId").asString()))
            throw new IllegalStateException("Mismatched feature batch");
        if (row.path("simulated").asBoolean(false))
            throw new IllegalStateException("Simulation in historical query");
        // Alert ledger overview used the short names code and day.
        if (row.has("code") && row.has("day") && row.has("measure")) {
            row.set("windCode", row.remove("code"));
            row.set("tradeDate", row.remove("day"));
            row.put("batchId", market.batchId());
        }
        if (row.has("windCode")) addAsset(row, market);
        if (row.has("equityCodes")) {
            var ids = row.putArray("equityAssetIds");
            for (var code : row.get("equityCodes"))
                ids.add(market.verify(code.asString(), "close", null).id());
            // This status describes the 60-point equity matrix only.
            row.put("matrixQualityStatus", !row.required("aligned").asBoolean() ? "unaligned"
                    : row.required("sampleCount").asInt() < 60 ? "warmup" : "ok");
            if (!row.has("availableAt")) row.putNull("availableAt");
        }
        return row;
    }

    private static void addAsset(ObjectNode row, MarketDirectory.Snapshot market) {
        var asset = market.verify(row.required("windCode").asString(), row.required("measure").asString(),
                row.hasNonNull("unit") ? row.get("unit").asString() : null);
        if (row.hasNonNull("assetId") && !asset.id().equals(row.get("assetId").asString()))
            throw new IllegalStateException("Stored asset ID differs from dim_asset");
        row.put("assetId", asset.id());
        if (row.has("windowStatus")) row.set("qualityStatus", row.get("windowStatus"));
        if (row.has("modelFeatures")) {
            var fields = row.putArray("modelFields");
            for (var key : row.get("modelFeatures")) {
                String name = field(key.asString());
                fields.add(name);
                // Derived inputs are reconstructed from the same day's DWS values for both storage layouts.
                switch (name) {
                    case "momentumScaled20" -> row.put(name, scaled(row, "momentum20", false));
                    case "downsideRatio20" -> row.put(name, scaled(row, "downsideVolatility20", false));
                    case "macdScaledDif" -> row.put(name, scaled(row, "macdDif", true));
                }
            }
        }
    }

    private static double scaled(ObjectNode row, String input, boolean relative) {
        if (!row.path(input).isNumber() || !row.path("volatility20").isNumber())
            throw new IllegalStateException("Missing equity input " + input);
        double value = row.get(input).asDouble();
        if (relative) value /= Double.parseDouble(row.required("value").asString());
        double scaled = value / Math.max(0.0001, row.get("volatility20").asDouble());
        if (!Double.isFinite(scaled)) throw new IllegalStateException("Non-finite equity model input");
        return scaled;
    }
}
