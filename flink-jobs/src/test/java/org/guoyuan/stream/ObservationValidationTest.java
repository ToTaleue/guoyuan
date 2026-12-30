package org.guoyuan.stream;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import org.junit.jupiter.api.Test;

class ObservationValidationTest {
    private static final String HASH = "0123456789abcdef".repeat(4);

    @Test
    void assetFieldsMatchTheOriginalAsciiPatterns() throws Exception {
        var asset = Observation.JSON.createObjectNode().put("wind_code", "A").put("display_name", "中文")
                .put("trade_date", "1900-01-01").put("measure", "close").put("unit", "price")
                .put("value", "0").put("batch_id", HASH).put("source_file_id", HASH).put("source_line", 2);
        matches(asset, "wind_code", "[A-Za-z0-9._-]{1,48}",
                List.of("A-9._a", "Z".repeat(48), "Z".repeat(49), "", " a", "A/1", "中文", "A\n"));
        matches(asset, "unit", "[a-z][a-z0-9_]{0,47}",
                List.of("a", "a" + "_".repeat(47), "a".repeat(49), "", "1a", "_a", "A", "a\n", "aé"));
        for (String field : List.of("batch_id", "source_file_id", "model_version")) {
            matches(asset, field, "[0-9a-f]{64}", List.of(HASH, "0".repeat(63), HASH + "0",
                    HASH.replace('f', 'F'), HASH.replace('0', 'g'), HASH.replace('0', '０'), HASH + "\n"));
        }
        matches(asset, "value", "-?[0-9]{1,12}(\\.[0-9]{1,12})?",
                List.of("00", "-0", "-123456789012.123456789012", "1234567890123", "0.1234567890123", "0.",
                        ".1", "", "-", "-.", "--0", "+0", "1e0", "1,0", "０.１", "1\r\n"));
    }

    @Test
    void turnoverMatchesTheOriginalUnsignedAsciiPattern() throws Exception {
        var indicator = Observation.JSON.createObjectNode().put("kind", "market_indicator")
                .put("indicator_code", "commodity_futures_turnover").put("observation_date", "2299-12-31")
                .put("unit", "万亿元").put("batch_id", HASH).put("source_file_id", HASH).put("source_row", 2);
        matches(indicator, "value", "[0-9]{1,18}(\\.[0-9]{1,20})?", List.of("0", "00", "0.", "-0", "+0", "０",
                "9".repeat(18) + "." + "0".repeat(20), "0." + "0".repeat(21), "9".repeat(19), "1.2.3"));
    }

    private static void matches(ObjectNode template, String field, String pattern, List<String> examples) throws Exception {
        for (String input : examples) {
            byte[] record = Observation.JSON.writeValueAsBytes(template.deepCopy().put(field, input));
            if (input.matches(pattern)) assertNotNull(Observation.parse(record, 0, 0));
            else assertThrows(IllegalArgumentException.class, () -> Observation.parse(record, 0, 0), field + "=" + input);
        }
    }
}
