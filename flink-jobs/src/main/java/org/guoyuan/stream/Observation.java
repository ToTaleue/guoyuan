package org.guoyuan.stream;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Objects;
import java.util.regex.Pattern;

/** The source business day is not a publication timestamp. A seal closes all dates up to it. */
public class Observation {
    static final ObjectMapper JSON = new ObjectMapper();
    static final long DAY = 86_400_000L;
    private static final Pattern CODE = Pattern.compile("[A-Za-z0-9._-]{1,48}");
    private static final Pattern SHA = Pattern.compile("[0-9a-f]{64}");

    public String wind_code, display_name, measure, unit, trade_date, value, available_at;
    public String batch_id, source_file_id, model_version, seal;
    public long source_line, revision;
    public boolean simulated;
    public Turnover turnover;

    public static class Turnover {
        public String trillion, batch_id, source_file_id, source_sheet, source_column;
        public long source_row;
    }
    @JsonIgnore public long offset;
    @JsonIgnore public long producerMillis;
    @JsonIgnore public int partition;

    public Observation() {}

    static void require(boolean condition, String message) {
        if (!condition) throw new IllegalArgumentException(message);
    }

    static Observation parse(byte[] bytes, int partition, long offset) throws Exception {
        Observation o = JSON.readValue(bytes, Observation.class);
        require(partition == 0, "One ordered replay partition required");
        o.offset = offset;
        o.partition = partition;
        if (o.seal != null) {
            require(o.wind_code == null && o.trade_date == null && o.value == null && o.turnover == null, "Invalid seal");
            o.timestamp();
            return o;
        }
        require(CODE.matcher(o.wind_code).matches() && !o.display_name.isBlank()
                && o.display_name.length() <= 96, "Bad asset");
        require(("yield".equals(o.measure) && "percent".equals(o.unit)) ||
                ("close".equals(o.measure) && o.unit.matches("[a-z][a-z0-9_]{0,47}")
                        && !"percent".equals(o.unit)), "Bad measure or unit");
        require(SHA.matcher(o.source_file_id).matches() && SHA.matcher(o.batch_id).matches()
                && o.source_line >= 2 && o.source_line < 1L << 32 && o.revision >= 0, "Bad lineage");
        require(o.model_version == null || (!o.simulated && SHA.matcher(o.model_version).matches()),
                "Bad model version");
        require(o.value.matches("-?[0-9]{1,12}(\\.[0-9]{1,12})?"), "Not Decimal(24,12)");
        o.timestamp();
        if (o.turnover != null) {
            Turnover t = o.turnover;
            require(!o.simulated && SHA.matcher(t.batch_id).matches() && SHA.matcher(t.source_file_id).matches()
                    && t.trillion.matches("[0-9]{1,18}(\\.[0-9]{1,20})?") && t.source_row > 0
                    && t.source_row < 1L << 32 && !t.source_column.isBlank() && !t.source_sheet.isBlank(),
                    "Invalid market turnover");
        }
        if (o.available_at != null) Instant.parse(o.available_at);
        return o;
    }

    long timestamp() {
        LocalDate day = LocalDate.parse(seal == null ? trade_date : seal);
        require(day.getYear() >= 1900 && day.getYear() <= 2299, "Outside Date32 range");
        return day.toEpochDay() * DAY;
    }

    String key() {
        return batch_id + "/" + wind_code + "/" + measure;
    }

    static Observation resolve(Observation a, Observation b) {
        require(a.key().equals(b.key()) && a.trade_date.equals(b.trade_date) && a.unit.equals(b.unit)
                && Objects.equals(a.model_version, b.model_version) && a.simulated == b.simulated,
                "Window identity mismatch");
        // The independent same-day market fact survives a carrier quote correction.
        if (a.turnover != null && b.turnover != null) {
            require(JSON.valueToTree(a.turnover).equals(JSON.valueToTree(b.turnover)), "Conflicting turnover");
        }
        Observation selected = a.revision > b.revision || (a.revision == b.revision && a.offset <= b.offset) ? a : b;
        if (selected.turnover == null) selected.turnover = a.turnover != null ? a.turnover : b.turnover;
        if (a.revision != b.revision) return selected;
        require(new BigDecimal(a.value).compareTo(new BigDecimal(b.value)) == 0
                && Objects.equals(a.available_at, b.available_at), "Same revision has conflicting values");
        return selected;
    }
}
