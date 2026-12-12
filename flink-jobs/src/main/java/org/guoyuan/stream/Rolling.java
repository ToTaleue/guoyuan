package org.guoyuan.stream;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

import org.apache.flink.api.common.functions.OpenContext;
import org.apache.flink.api.common.state.ListState;
import org.apache.flink.api.common.state.ListStateDescriptor;
import org.apache.flink.streaming.api.functions.KeyedProcessFunction;
import org.apache.flink.util.Collector;

/** Keep the last 20 observations per asset in checkpointed keyed state, not in the JVM cache. */
final class Rolling extends KeyedProcessFunction<String, Observation, String> {
    private transient ListState<Observation> history;
    private transient Map<String, FrozenModel> models;

    @Override
    public void open(OpenContext context) {
        history = getRuntimeContext().getListState(new ListStateDescriptor<>("last-twenty-v1", Observation.class));
        models = new HashMap<>();
    }

    @Override
    public void processElement(Observation value, Context ctx, Collector<String> out) throws Exception {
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
        Map<String, Object> row = DailyFeatures.compute(window);
        if (value.model_version != null) {
            FrozenModel model = models.get(value.model_version);
            if (model == null) {
                model = new FrozenModel(Path.of("/replay/models"), value.model_version);
                models.put(value.model_version, model);
            }
            model.apply(row);
        } else if (value.simulated) {
            FrozenModel.labelExample(row);
        }
        out.collect(Observation.JSON.writeValueAsString(row));
        if (window.size() == 21) window.remove(0);
        history.update(window);
    }
}
