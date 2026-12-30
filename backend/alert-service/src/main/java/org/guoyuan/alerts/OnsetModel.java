package org.guoyuan.alerts;

import tools.jackson.databind.JsonNode;
import static org.guoyuan.alerts.Policy.*;

/** First-day score. Uses the existing two Flink vectors. See volatility/onset.py for training. */
record OnsetModel(double[] weights, double threshold, int quiet, int gap) {
    static final String VERSION = "episode-onset-v1";
    static final int WIDTH = 59;
    private static final int[][] RATIOS = {{1,0}, {2,0}, {3,0}, {4,0}, {5,6}, {3,1}, {4,5}};

    static OnsetModel load(JsonNode node) {
        require(VERSION.equals(node.path("version").asString()), "Unknown onset design");
        double threshold = number(node.path("threshold"));
        JsonNode quiet = node.path("quiet"), gap = node.path("gap");
        require(threshold > 0 && threshold < 1
                && quiet.isIntegralNumber() && quiet.asDouble() >= 1 && quiet.asDouble() <= 20
                && gap.isIntegralNumber() && gap.asDouble() >= 5 && gap.asDouble() <= 60, "Invalid onset limits");
        return new OnsetModel(vector(node.path("coefficients"), WIDTH, false), threshold, quiet.asInt(), gap.asInt());
    }

    double score(double[] now, double[] previous) {
        require(previous.length == FIELDS.size(), "Wrong previous factor width");
        double z = logit(weights, now);
        for (int i = 0; i < 9; i++) {
            double level = Math.log1p(Math.min(now[i], 10));
            double delta = level - Math.log1p(Math.min(previous[i], 10));
            z += weights[18 + i] * delta + weights[27 + i] * Math.abs(delta);
            z += weights[50 + i] * level * now[9];
        }
        for (int i = 0; i < RATIOS.length; i++) {
            double ratio = Math.log(now[RATIOS[i][0]] + .125) - Math.log(now[RATIOS[i][1]] + .125);
            z += weights[36 + i] * ratio + weights[43 + i] * Math.abs(ratio);
        }
        return sigmoid(z);
    }
}
