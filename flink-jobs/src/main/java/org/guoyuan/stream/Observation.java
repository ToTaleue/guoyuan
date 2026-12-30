package org.guoyuan.stream;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Objects;

/** The source business day is not a publication timestamp. A seal closes all dates up to it. */
public class Observation {
    static final ObjectMapper JSON = new ObjectMapper();
    static final long DAY = 86_400_000L;
    // Separate the full supported 1900–2299 business-date range in event time, preserving trade_date.
    private static final long ROUND_SPAN = 146400L * DAY;

    public String kind, wind_code, display_name, measure, unit, trade_date, value, available_at;
    public String indicator_code, observation_date;
    public String batch_id, source_file_id, model_version, seal;
    public String source_column, source_sheet;
    public long source_line, source_row, revision;
    public boolean simulated;
    public Turnover turnover;

    public static class Turnover {
        public String trillion, batch_id, source_file_id, source_sheet, source_column;
        public long source_row;
    }
    @JsonIgnore public long offset;
    @JsonIgnore public long replayRound;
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
            require(o.kind == null && o.wind_code == null && o.trade_date == null
                    && o.observation_date == null && o.value == null && o.turnover == null, "Invalid seal");
            o.timestamp();
            return o;
        }
        if ("market_indicator".equals(o.kind)) {
            require("commodity_futures_turnover".equals(o.indicator_code), "Unknown market indicator");
            require(o.observation_date != null && "万亿元".equals(o.unit), "Invalid market indicator");
            require(isHash(o.batch_id) && isHash(o.source_file_id)
                    && o.source_row >= 2 && o.source_row < 1L << 32, "Bad indicator lineage");
            require(isDecimal(o.value, false, 18, 20), "Invalid market indicator value");
            o.timestamp();
            if (o.available_at != null) Instant.parse(o.available_at);
            return o;
        }
        require("asset".equals(o.kind) || o.kind == null, "Unknown replay record kind");
        require(isCode(o.wind_code) && !o.display_name.isBlank()
                && o.display_name.length() <= 96, "Bad asset");
        require(("yield".equals(o.measure) && "percent".equals(o.unit)) ||
                ("close".equals(o.measure) && isUnit(o.unit)
                        && !"percent".equals(o.unit)), "Bad measure or unit");
        require(isHash(o.source_file_id) && isHash(o.batch_id)
                && o.source_line >= 2 && o.source_line < 1L << 32 && o.revision >= 0, "Bad lineage");
        require(o.model_version == null || (!o.simulated && isHash(o.model_version)),
                "Bad model version");
        require(isDecimal(o.value, true, 12, 12), "Not Decimal(24,12)");
        o.timestamp();
        if (o.turnover != null) {
            Turnover t = o.turnover;
            require(!o.simulated && isHash(t.batch_id) && isHash(t.source_file_id)
                    && isDecimal(t.trillion, false, 18, 20) && t.source_row > 0
                    && t.source_row < 1L << 32 && !t.source_column.isBlank() && !t.source_sheet.isBlank(),
                    "Invalid market turnover");
        }
        if (o.available_at != null) Instant.parse(o.available_at);
        return o;
    }

    private static boolean isCode(String value) {
        if (value.isEmpty() || value.length() > 48) return false;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (!lower(c) && !(c >= 'A' && c <= 'Z') && !digit(c) && c != '.' && c != '_' && c != '-') return false;
        }
        return true;
    }

    private static boolean isUnit(String value) {
        if (value.isEmpty() || value.length() > 48 || !lower(value.charAt(0))) return false;
        for (int i = 1; i < value.length(); i++) {
            char c = value.charAt(i);
            if (!lower(c) && !digit(c) && c != '_') return false;
        }
        return true;
    }

    private static boolean isHash(String value) {
        if (value.length() != 64) return false;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (!digit(c) && !(c >= 'a' && c <= 'f')) return false;
        }
        return true;
    }

    private static boolean isDecimal(String value, boolean signed, int maxWhole, int maxFraction) {
        if (value.isEmpty()) return false;
        int start = signed && value.charAt(0) == '-' ? 1 : 0;
        int i = start;
        while (i < value.length() && digit(value.charAt(i))) i++;
        if (i == start || i - start > maxWhole) return false;
        if (i == value.length()) return true;
        int fraction = value.length() - i - 1;
        if (value.charAt(i++) != '.' || fraction < 1 || fraction > maxFraction) return false;
        while (i < value.length() && digit(value.charAt(i))) i++;
        return i == value.length();
    }

    private static boolean digit(char c) { return c >= '0' && c <= '9'; }

    private static boolean lower(char c) { return c >= 'a' && c <= 'z'; }

    boolean isMarketIndicator() {
        return seal == null && "market_indicator".equals(kind);
    }

    boolean isAsset() {
        return seal == null && !isMarketIndicator();
    }

    String day() {
        return "market_indicator".equals(kind) ? observation_date : trade_date;
    }

    long timestamp() {
        LocalDate day = LocalDate.parse(seal == null ? day() : seal);
        require(day.getYear() >= 1900 && day.getYear() <= 2299, "Outside Date32 range");
        return day.toEpochDay() * DAY;
    }

    long eventTimestamp() {
        return Math.addExact(timestamp(), Math.multiplyExact(replayRound, ROUND_SPAN));
    }

    String roundKey() { return replayRound == 0 ? key() : replayRound + "/" + key(); }

    String key() {
        if ("market_indicator".equals(kind)) return batch_id + "/indicator/" + indicator_code;
        return batch_id + "/" + wind_code + "/" + measure;
    }

    static Observation resolve(Observation a, Observation b) {
        require(a.key().equals(b.key()) && a.day().equals(b.day()) && Objects.equals(a.unit, b.unit)
                && Objects.equals(a.model_version, b.model_version) && a.simulated == b.simulated,
                "Window identity mismatch");
        if ("market_indicator".equals(a.kind)) {
            require(new BigDecimal(a.value).compareTo(new BigDecimal(b.value)) == 0
                    && Objects.equals(a.available_at, b.available_at)
                    && a.source_row == b.source_row
                    && Objects.equals(a.source_file_id, b.source_file_id),
                    "Conflicting market indicator");
            return a.offset <= b.offset ? a : b;
        }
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
