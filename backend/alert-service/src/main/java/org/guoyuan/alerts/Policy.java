package org.guoyuan.alerts;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

record Policy(String profile, String version, String checksum, String source, double[] weights,
              double watch, double gate, double cutoff, Persistence persistence, OnsetModel onset,
              boolean example, String disabled) {
    record Persistence(double threshold, int gap) {}
    static final String VERSION = "volatility-risk-v1";
    static final List<String> FIELDS = List.of("vol20", "vol10", "vol5", "rms3", "abs1", "mad5", "mad20",
            "down1", "down5", "yield");
    private static final int BASE_WIDTH = 1 + FIELDS.size();
    private static final int EXCESS_TERMS = 7;

    static void require(boolean condition, String error) {
        if (!condition) throw new IllegalArgumentException(error);
    }

    static String sha(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    static String id(String... parts) {
        return sha(String.join("|", parts).getBytes(StandardCharsets.UTF_8));
    }

    static Policy disabled(String why) {
        return new Policy("off", "", "", "", new double[0], 0, 0, 0, null, null, false, why);
    }

    static Policy load(ObjectMapper json, String profile, boolean demo, Path folder) throws IOException {
        if (profile.equals("off")) return disabled("off");
        boolean discovery = profile.equals("discovery");
        require(discovery || Set.of("balanced", "precise", "sensitive", "persistent").contains(profile),
                "Unknown profile");
        byte[] bytes;
        if (demo) {
            try (var input = Policy.class.getResourceAsStream("/example-rule.json")) {
                bytes = input.readAllBytes();
            }
        } else {
            Path file = folder.resolve("rule.json");
            if (Files.notExists(file)) return disabled("no_rule");
            bytes = Files.readAllBytes(file);
            require(sha(bytes).equals(Files.readString(folder.resolve("rule.sha256")).strip()), "Bad rule checksum");
        }
        JsonNode root = json.readTree(bytes);
        require(VERSION.equals(root.path("version").asString()) && demo == root.path("example").asBoolean(false),
                "Incompatible risk rule");
        if (!demo) require("2023-12-31".equals(root.path("train_end").asString())
                && "2024-12-31".equals(root.path("validation_end").asString()), "Incompatible training period");
        require(FIELDS.equals(root.path("features").valueStream().map(JsonNode::asString).toList()),
                "Wrong factor order");
        require(!root.has("design") || root.get("design").isString(), "Invalid scoring design");
        String design = root.has("design") ? root.get("design").asString() : "base";
        int width = switch (design) {
            case "base" -> BASE_WIDTH;
            case "excess-v1" -> BASE_WIDTH + EXCESS_TERMS;
            default -> throw new IllegalArgumentException("Unknown scoring design");
        };
        double[] weights = vector(root.path("coefficients"), width, false);
        boolean persistent = profile.equals("persistent") || discovery;
        Persistence setting = null;
        if (root.has("persistence")) {
            var node = root.get("persistence");
            double threshold = number(node.path("threshold"));
            var gap = node.path("gap");
            require(threshold > 0 && threshold < 1 && gap.isIntegralNumber()
                    && gap.asDouble() >= 2 && gap.asDouble() <= 20, "Invalid reminder settings");
            setting = new Persistence(threshold, gap.asInt());
        }
        require(!persistent || setting != null, "No calibrated reminders in this rule");
        OnsetModel onset = null;
        if (root.has("onset")) {
            require(design.equals("excess-v1") && setting != null && !demo, "Incomplete discovery rule");
            onset = OnsetModel.load(root.get("onset"));
        }
        require(!discovery || onset != null, "No calibrated onset model in this rule");
        var choice = root.path("profiles").path(persistent ? "balanced" : profile);
        double gate = number(choice.path("gate")), cut = number(choice.path("cutoff"));
        double watch = number(root.path("watch"));
        require(gate > 0 && gate <= 10 && cut > 0 && cut < 1 && watch > 0 && watch < 1, "Invalid thresholds");
        return new Policy(profile, id(sha(bytes), profile), sha(bytes), new String(bytes, StandardCharsets.UTF_8),
                weights, watch, gate, cut, persistent ? setting : null, discovery ? onset : null, demo, null);
    }

    static double number(JsonNode value) {
        require(value.isNumber() && Double.isFinite(value.asDouble()), "Invalid number");
        return value.asDouble();
    }

    static double[] vector(JsonNode values, int size, boolean nonnegative) {
        require(values.isArray() && values.size() == size, "Bad feature width");
        double[] v = new double[size];
        for (int i = 0; i < size; i++) {
            v[i] = number(values.get(i));
            require(!nonnegative || v[i] >= 0, "Negative magnitude");
        }
        return v;
    }

    static double logit(double[] weights, double[] x) {
        require(x.length == FIELDS.size(), "Bad feature width");
        double z = weights[0];
        for (int i=0; i < x.length; i++) {
            double value = i == x.length-1 ? x[i] : Math.log1p(Math.min(10, x[i]));
            z += weights[i+1] * value;
        }
        // The frozen design adds uncapped excess terms for vol20 through mad20.
        if (weights.length >= BASE_WIDTH + EXCESS_TERMS) {
            for (int i = 0; i < EXCESS_TERMS; i++) {
                z += weights[BASE_WIDTH + i] * Math.log1p(Math.max(0.0, x[i] - 1.0));
            }
        }
        return z;
    }

    static double sigmoid(double z) {
        return 1.0 / (1.0 + Math.exp(-Math.clamp(z, -40., 40.)));
    }

    double score(double[] x) {
        return sigmoid(logit(weights, x));
    }

    boolean shock(double[] x) {
        return x[4] >= gate && score(x) > cutoff;
    }
}
