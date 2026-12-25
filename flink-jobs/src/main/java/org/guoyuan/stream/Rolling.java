package org.guoyuan.stream;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

import org.apache.flink.api.common.functions.OpenContext;
import org.apache.flink.api.common.state.ListState;
import org.apache.flink.api.common.state.ListStateDescriptor;
import org.apache.flink.api.common.state.ValueState;
import org.apache.flink.api.common.state.ValueStateDescriptor;
import org.apache.flink.streaming.api.functions.KeyedProcessFunction;
import org.apache.flink.util.Collector;

/** Keep the last 20 observations per asset in checkpointed keyed state, not in the JVM cache. */
final class Rolling extends KeyedProcessFunction<String, Observation, String> {
    private final String modelDirectory;
    private transient ListState<Observation> history;
    private transient Map<String, FrozenModel> models;
    private transient ValueState<double[]> prior;
    private transient ValueState<Indicators> technical;
    private transient ValueState<PatternState> patterns;
    private transient PatternState.Rules rules;
    private transient boolean profile;

    Rolling() {
        this("/replay/models");
    }

    Rolling(String modelDirectory) {
        this.modelDirectory = modelDirectory;
    }

    @Override
    public void open(OpenContext context) throws Exception {
        history = getRuntimeContext().getListState(new ListStateDescriptor<>("last-twenty-v1", Observation.class));
        models = new HashMap<>();
        prior = getRuntimeContext().getState(new ValueStateDescriptor<>("prior-risk-v1", double[].class));
        technical = getRuntimeContext().getState(new ValueStateDescriptor<>("technical-v1", Indicators.class));
        patterns = getRuntimeContext().getState(new ValueStateDescriptor<>("patterns-v1", PatternState.class));
        rules = PatternState.Rules.from(System.getenv());
        profile = Boolean.parseBoolean(System.getenv("PROFILE_FEATURES"));
    }

    @Override
    public void processElement(Observation value, Context ctx, Collector<String> out) throws Exception {
        long started = profile ? System.nanoTime() : 0;
        var window = new ArrayList<Observation>(21);
        history.get().forEach(window::add);
        if (!window.isEmpty()) {
            Observation prev = window.get(window.size() - 1);
            // Kafka can replay a sealed day after a restart while operator watermarks catch up.
            if (prev.trade_date.compareTo(value.trade_date) >= 0) {
                ctx.output(DailyJob.LATE, value);
                return;
            }
            Observation.require(prev.unit.equals(value.unit) && Objects.equals(prev.model_version, value.model_version)
                    && prev.simulated == value.simulated, "Unit or model changed within a batch");
        }
        window.add(value);
        var changes = new ArrayList<Double>(20);
        Map<String, Object> row = DailyFeatures.compute(window, changes);
        boolean bond = "yield".equals(value.measure);
        Indicators indicators = technical.value();
        if (indicators == null) indicators = new Indicators();
        indicators.update(window, changes, row);
        technical.update(indicators);
        if (profile) {
            row.put("feature_calc_ns", System.nanoTime() - started);
            row.put("producer_ms", value.producerMillis);
        }
        double high = 0;
        String trainingEnd = null;
        if (value.model_version != null) {
            FrozenModel model = models.get(value.model_version);
            if (model == null) {
                model = new FrozenModel(Path.of(modelDirectory), value.model_version);
                models.put(value.model_version, model);
            }
            long inference = profile ? System.nanoTime() : 0;
            model.apply(row);
            if (profile && row.get("state") != null) row.put("state_inference_ns", System.nanoTime() - inference);
            high = model.volatility95();
            trainingEnd = model.trainingEnd();
        } else if (value.simulated) {
            FrozenModel.labelExample(row);
            high = bond ? 1.65 : 0.009; // synthetic scale, never used for a file feed
        }
        // Warm the previous vector on training rows. Break the crossing chain at every invalid window.
        if ("ok".equals(row.get("window_status")) && high > 0) {
            double[] current = RiskFactors.vector(changes, bond, high);
            if (row.get("state") != null) {
                ctx.output(DailyJob.RISK, RiskFactors.message(row, current, prior.value(), high, trainingEnd));
            }
            prior.update(current);
        } else {
            prior.clear();
        }
        PatternState pattern = patterns.value();
        if (pattern == null) pattern = new PatternState();
        pattern.update(row, changes, rules);
        patterns.update(pattern);
        // Include invalid post-training observations so no CEP match can span a gap in quality.
        if (value.simulated || (trainingEnd != null && value.trade_date.compareTo(trainingEnd) > 0)) {
            ctx.output(DailyJob.SIGNALS, RegimeCep.Signal.from(row, rules));
        }
        out.collect(Observation.JSON.writeValueAsString(row));
        if (window.size() == 21) window.remove(0);
        history.update(window);
    }
}
