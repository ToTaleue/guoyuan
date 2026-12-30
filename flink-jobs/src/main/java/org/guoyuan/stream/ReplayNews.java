package org.guoyuan.stream;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class ReplayNews {
    static final String TOPIC = "news.received";
    record Event(String id, String day, byte[] value) {}

    static Event parse(byte[] value) throws Exception {
        Observation.require(value.length <= 16384, "Oversized news event");
        var event = Observation.JSON.readTree(value);
        String id = event.path("event_id").asText();
        String day = event.path("trade_date").asText();
        Observation.require(event.isObject() && id.matches("[a-f0-9]{64}") && event.path("replay").isBoolean()
                && event.path("replay").booleanValue(), "Invalid replay news event");
        Observation.require(LocalDate.parse(day).toString().equals(day), "Invalid news day");
        for (String field : List.of("published_at", "source", "source_record_key", "title", "summary")) {
            Observation.require(event.path(field).isTextual() && !event.path(field).asText().isBlank(), "Invalid news " + field);
        }
        Observation.require(Set.of("high", "medium", "info").contains(event.path("alert_level").asText())
                && Set.of("strong_negative", "negative", "neutral", "positive").contains(event.path("sentiment").asText()),
                "Invalid news classification");
        Observation.require(event.has("content_id") && (event.path("content_id").isNull() || event.path("content_id").isTextual()),
                "Invalid news content_id");
        for (String field : List.of("matched_keywords", "asset_ids", "wind_codes")) {
            Observation.require(event.path(field).isArray(), "Invalid news " + field);
            for (JsonNode item : event.path(field)) Observation.require(item.isTextual(), "Invalid news " + field);
        }
        return new Event(id, day, value);
    }

    static Map<String, List<Event>> load(Path path, String hash, String from, String until, Set<String> days) throws Exception {
        var digest = MessageDigest.getInstance("SHA-256");
        var selected = new HashMap<String, List<Event>>();
        var ids = new HashSet<String>();
        String previous = "";
        try (var input = new BufferedReader(new InputStreamReader(new DigestInputStream(Files.newInputStream(path), digest),
                StandardCharsets.UTF_8.newDecoder()))) {
            for (String line; (line = input.readLine()) != null;) {
                var event = parse(line.getBytes(StandardCharsets.UTF_8));
                Observation.require(event.day().compareTo(previous) >= 0 && ids.add(event.id()), "Unsorted or duplicate news");
                previous = event.day();
                if (previous.compareTo(from) >= 0 && previous.compareTo(until) <= 0) {
                    Observation.require(days.contains(previous), "News date has no observations");
                    selected.computeIfAbsent(previous, key -> new ArrayList<>()).add(event);
                }
            }
        }
        Observation.require(HexFormat.of().formatHex(digest.digest()).equals(hash), "News checksum mismatch");
        return selected;
    }

    static List<Event> demo(String day) throws Exception {
        var date = LocalDate.parse(day);
        if (date.getDayOfWeek().getValue() != 1 && date.getDayOfWeek().getValue() != 4) return List.of();
        boolean warning = date.getDayOfWeek().getValue() == 1;
        var event = Observation.JSON.createObjectNode();
        event.put("event_id", Replay.hash("guoyuan.synthetic.news.v1:" + day));
        event.put("trade_date", day);
        event.put("published_at", day);
        event.put("source", "模拟资讯");
        event.put("source_record_key", "demo:" + day);
        event.put("title", warning ? "模拟：成长指数大幅拉升" : "模拟：宽基指数行情观察");
        event.put("summary", "演示资讯，仅用于验证实时资讯回放。");
        event.putNull("content_id");
        event.put("sentiment", warning ? "positive" : "neutral");
        event.put("alert_level", warning ? "high" : "info");
        var keywords = event.putArray("matched_keywords");
        if (warning) keywords.add("大幅拉升");
        event.putArray("asset_ids");
        event.putArray("wind_codes").add(warning ? "EXAMPLE.2" : "EXAMPLE.1");
        event.put("replay", true);
        event.put("simulated", true);
        return List.of(parse(Observation.JSON.writeValueAsBytes(event)));
    }
}
