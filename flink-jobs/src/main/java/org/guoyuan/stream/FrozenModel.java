package org.guoyuan.stream;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Map;
import java.util.Objects;

import static org.guoyuan.stream.Observation.require;

/** Inference only. Read the canonical bytes exported by prepare.py from the frozen Python model. */
final class FrozenModel {
    private final JsonNode model;
    private final String version, trainEnd;
    private final double volatility95;
    private static final String[] IDENTITY = {"wind_code", "measure", "unit", "feature_version"};
    private final double[][] projectedBack;
    private final String[] featureNames;
    private final boolean equityInputs;

    FrozenModel(Path root, String version) throws Exception {
        require(version.matches("[a-f0-9]{64}"), "Invalid model path");
        byte[] bytes = Files.readAllBytes(root.resolve(version + ".json"));
        String actual = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        require(actual.equals(version), "Model checksum mismatch");
        this.version = version;
        model = Observation.JSON.readTree(bytes);
        trainEnd = model.required("train_end").asText();
        volatility95 = model.required("volatility_95").asDouble();
        require(model.path("algorithm").asText().equals("daily-pca-kmeans-v1")
                && model.path("feature_version").asText().equals(DailyFeatures.VERSION), "Unsupported model");
        equityInputs = model.has("input_version");
        if (equityInputs) {
            require("guoyuan-equity-inputs-v1".equals(model.get("input_version").asText())
                    && "close".equals(model.path("measure").asText()), "Unsupported equity inputs");
        }
        int n = model.required("features").size();
        int p = model.required("axes").size();
        require(n > 0 && p > 0 && model.required("mean").size() == n
                && model.required("scale").size() == n && model.required("profiles").size() == 3
                && model.required("centers").size() == 3, "Bad model shape");
        for (JsonNode axis : model.get("axes")) require(axis.size() == n, "Bad PCA shape");
        for (JsonNode center : model.get("centers")) require(center.size() == p, "Bad centroid");
        featureNames = new String[n];
        projectedBack = new double[3][n];
        for (int j = 0; j < n; j++) {
            featureNames[j] = model.get("features").get(j).asText();
            for (int k = 0; k < 3; k++) for (int i = 0; i < p; i++) {
                projectedBack[k][j] += model.get("axes").get(i).get(j).asDouble()
                        * model.get("centers").get(k).get(i).asDouble();
            }
        }
    }

    double volatility95() { return volatility95; }
    String trainingEnd() { return trainEnd; }

    void apply(Map<String, Object> row) throws IOException {
        for (String k : IDENTITY) {
            require(Objects.equals(row.get(k), model.required(k).asText()), "Model mismatch: " + k);
        }
        if (!row.get("window_status").equals("ok") ||
                row.get("trade_date").toString().compareTo(trainEnd) <= 0) return;
        if (equityInputs) {
            require(Indicators.VERSION.equals(row.get("indicator_version"))
                    && row.get("indicator_samples") instanceof Number, "Missing technical indicators");
            // A replay starting after training can have 20 changes before the 26th close seeds DIF.
            if (((Number) row.get("indicator_samples")).intValue() < 26) return;
        }
        double[] z = new double[featureNames.length];
        for (int j = 0; j < z.length; j++) {
            String key = featureNames[j];
            Object input = equityInputs ? equityInput(row, key) : row.get(key);
            double scale = model.get("scale").get(j).asDouble();
            require(input instanceof Number && scale > 0, "Missing feature or invalid scale");
            z[j] = (((Number) input).doubleValue() - model.get("mean").get(j).asDouble()) / scale;
        }
        double[] projected = new double[model.get("axes").size()];
        for (int i = 0; i < projected.length; i++) {
            JsonNode axis = model.get("axes").get(i);
            for (int j = 0; j < z.length; j++) projected[i] += axis.get(j).asDouble() * z[j];
        }
        int best = -1, runner = -1;
        double first = Double.POSITIVE_INFINITY, second = Double.POSITIVE_INFINITY;
        for (int k = 0; k < 3; k++) {
            JsonNode center = model.get("centers").get(k);
            double sum = 0;
            for (int i = 0; i < projected.length; i++) {
                double d = projected[i] - center.get(i).asDouble();
                sum += d * d;
            }
            double distance = Math.sqrt(sum);
            require(Double.isFinite(distance), "Invalid distance");
            if (distance < first) {
                runner = best;
                second = first;
                first = distance;
                best = k;
            } else if (distance < second) {
                runner = k;
                second = distance;
            }
        }
        row.put("model_version", version);
        row.put("state", best);
        row.put("state_name", model.get("profiles").get(best).required("name").asText());
        row.put("distance", first);
        row.put("separation", second > 0 ? (second - first) / second : 0);
        row.put("volatility_95", volatility95);
        // For orthonormal PCA axes, the per-feature differences of squared distances
        // to the back-projected centroids sum to the winning margin in PCA space.
        double[] contribution = new double[z.length];
        for (int j = 0; j < z.length; j++) {
            double near = projectedBack[best][j], other = projectedBack[runner][j];
            contribution[j] = (2 * z[j] - near - other) * (near - other);
        }
        row.put("runner_up_name", model.get("profiles").get(runner).required("name").asText());
        row.put("distance_margin_sq", second * second - first * first);
        row.put("model_features", featureNames);
        row.put("feature_contributions", contribution);
        row.put("model_train_end", trainingEnd());
    }

    // Keep stored indicators in their native units. Only model inputs use the one-basis-point floor.
    private static Object equityInput(Map<String, Object> row, String key) {
        double sigma = Math.max((double) row.get("volatility_20"), 0.0001);
        return switch (key) {
            case "momentum_scaled_20" -> (double) row.get("momentum_20") / sigma;
            case "downside_ratio_20" -> (double) row.get("downside_volatility_20") / sigma;
            case "macd_scaled_dif" -> (double) row.get("macd_dif") / Double.parseDouble((String) row.get("value")) / sigma;
            case "volatility_20", "rsi_14" -> row.get(key);
            default -> throw new IllegalArgumentException("Unknown equity model input: " + key);
        };
    }

    static void labelExample(Map<String, Object> row) {
        if (!row.get("window_status").equals("ok")) return;
        boolean yield = row.get("measure").equals("yield");
        double momentum = ((Number) row.get("momentum_20")).doubleValue();
        double band = yield ? 5 : 0.02;
        int state = momentum < -band ? 0 : momentum > band ? 2 : 1;
        String[] names = yield ? new String[]{"利率下行", "区间震荡", "利率上行"} :
                new String[]{"防御", "震荡", "进攻"};
        row.put("state", state);
        row.put("state_name", names[state]);
        row.put("model_version", "example-momentum-v1");
    }
}
