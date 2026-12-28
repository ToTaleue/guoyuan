package com.guoyuan.market.data;

import java.math.BigInteger;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.server.ResponseStatusException;

import tools.jackson.databind.JsonNode;

@Repository
class ContentSearch {
    private static final String ALIAS = "guoyuan-content";
    private static final String PERSISTENCE = "2m";
    private static final int RESULT_WINDOW = 10_000;
    private static final String SEARCH_TIMEOUT = "5s";
    private static final char OPEN_MARK = '\uE000';
    private static final char CLOSE_MARK = '\uE001';
    private static final List<String> FIELDS = List.of("title", "summary", "body", "ocr_text");
    private final JdbcClient mysql;
    private final RestClient elastic;

    ContentSearch(JdbcClient mysql, @Value("${guoyuan.content-search.url}") String url) {
        this.mysql = mysql;
        var requests = new JdkClientHttpRequestFactory(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1)).build());
        requests.setReadTimeout(Duration.ofSeconds(8));
        this.elastic = RestClient.builder().baseUrl(url).requestFactory(requests).build();
    }

    Map<String, SourceCoverage> sourceCoverage() {
        var dates = Map.of("first_date", Map.of("min", Map.of("field", "content_date", "format", "yyyy-MM-dd")),
                "last_date", Map.of("max", Map.of("field", "content_date", "format", "yyyy-MM-dd")),
                "missing_published", Map.of("missing", Map.of("field", "published_at")));
        var response = elastic.post().uri("/" + ALIAS + "/_search?allow_partial_search_results=false")
                .body(Map.of("size", 0, "timeout", "3s", "track_total_hits", true, "aggs", Map.of("sources", Map.of(
                        "terms", Map.of("field", "source_type", "size", 20), "aggs", dates))))
                .retrieve().body(JsonNode.class);
        if (response == null || response.path("timed_out").asBoolean() || response.path("_shards").path("failed").asInt() > 0) {
            throw new RestClientException("Content index coverage did not complete");
        }
        var coverage = new HashMap<String, SourceCoverage>();
        for (var bucket : response.path("aggregations").path("sources").path("buckets")) {
            String first = bucket.path("first_date").path("value_as_string").asString(null);
            String last = bucket.path("last_date").path("value_as_string").asString(null);
            coverage.put(bucket.path("key").asString(), new SourceCoverage(bucket.path("doc_count").asLong(),
                    first == null ? null : LocalDate.parse(first), last == null ? null : LocalDate.parse(last),
                    bucket.path("missing_published").path("doc_count").asLong()));
        }
        if (coverage.values().stream().mapToLong(SourceCoverage::rows).sum() != response.path("hits").path("total").path("value").asLong(-1)) {
            throw new RestClientException("Content index coverage is incomplete");
        }
        return coverage;
    }

    record SourceCoverage(long rows, LocalDate firstDate, LocalDate lastDate, long missingPublishedAt) {}

    SearchPage query(String query, String sort, ContentController.Filters filters, SearchCursor after) {
        if (after != null && (!query.equals(after.query()) || !sort.equals(after.sort()) || !filters.equals(after.filters()) ||
                after.pit() == null || after.pit().isBlank() || after.values() == null || !after.values().isArray() ||
                after.values().size() != (sort.equals("relevance") ? 4 : 3))) {
            throw ContentController.bad("Search cursor does not match the query");
        }
        String pit = null;
        boolean keep = false;
        try {
            pit = after == null ? openSnapshot() : after.pit();
            var items = new ArrayList<ContentController.Card>();
            JsonNode values = after == null ? null : after.values();
            int batchSize = filters.limit() + 1;
            long totalCount = 0;
            for (int batch = 0; batch < 3; batch++) {
                var response = execute(request(query, sort, filters, pit, values, batchSize, batch == 0));
                pit = response.path("pit_id").asString(pit);
                var matches = response.path("hits");
                if (batch == 0) totalCount = matches.path("total").path("value").asLong();
                var hits = matches.path("hits");
                var cards = cards(hits);
                for (JsonNode hit : hits) {
                    if (items.size() == filters.limit()) {
                        keep = true;
                        return new SearchPage(items, new SearchCursor(query, sort, filters, pit, values), totalCount);
                    }
                    values = hit.path("sort");
                    var card = matchedCard(hit, cards);
                    if (card != null) items.add(card);
                }
                if (hits.size() < batchSize) return new SearchPage(items, null, totalCount);
            }
            keep = true;
            return new SearchPage(items, new SearchCursor(query, sort, filters, pit, values), totalCount);
        } catch (RestClientResponseException error) {
            if (after != null && error.getStatusCode().value() == 404) {
                throw new ResponseStatusException(HttpStatus.GONE, "Search cursor expired");
            }
            throw unavailable();
        } catch (RestClientException error) {
            throw unavailable();
        } finally {
            if (!keep) closeSnapshot(pit);
        }
    }

    SearchPage numberedPage(String query, String sort, ContentController.Filters filters, long offset) {
        String pit = null;
        try {
            pit = openSnapshot();
            var body = request(query, sort, filters, pit, null, filters.limit(), true);
            long totalCount;
            JsonNode response;
            if (offset + filters.limit() <= RESULT_WINDOW) {
                body.put("from", offset);
                response = execute(body);
                totalCount = response.path("hits").path("total").path("value").asLong();
            } else {
                var seek = new HashMap<>(body);
                seek.remove("highlight");
                seek.put("_source", false);
                // Use the final hit in the first window as the starting point for search_after.
                int firstWindow = (int) Math.min(offset, RESULT_WINDOW);
                seek.put("from", firstWindow - 1);
                seek.put("size", 1);
                response = execute(seek);
                pit = response.path("pit_id").asString(pit);
                totalCount = response.path("hits").path("total").path("value").asLong();
                if (offset >= totalCount) return new SearchPage(List.of(), null, totalCount);

                JsonNode values = response.path("hits").path("hits").path(0).path("sort");
                seek.remove("from");
                seek.put("track_total_hits", false);
                for (long remaining = offset - firstWindow; remaining > 0;) {
                    int size = (int) Math.min(remaining, RESULT_WINDOW);
                    seek.put("size", size);
                    seek.put("pit", snapshot(pit));
                    seek.put("search_after", values);
                    response = execute(seek);
                    pit = response.path("pit_id").asString(pit);
                    values = response.path("hits").path("hits").path(size - 1).path("sort");
                    remaining -= size;
                }
                body.put("pit", snapshot(pit));
                body.put("track_total_hits", false);
                body.put("search_after", values);
                response = execute(body);
            }
            pit = response.path("pit_id").asString(pit);
            var hits = response.path("hits").path("hits");
            var cards = cards(hits);
            var items = new ArrayList<ContentController.Card>();
            for (JsonNode hit : hits) {
                var card = matchedCard(hit, cards);
                if (card != null) items.add(card);
            }
            return new SearchPage(items, null, totalCount);
        } catch (RestClientException error) {
            throw unavailable();
        } finally {
            closeSnapshot(pit);
        }
    }

    private String openSnapshot() {
        var result = elastic.post().uri("/" + ALIAS + "/_pit?keep_alive=" + PERSISTENCE).retrieve().body(JsonNode.class);
        String id = result == null ? "" : result.path("id").asString();
        if (id.isBlank()) throw new RestClientException("Search snapshot unavailable");
        return id;
    }

    private void closeSnapshot(String pit) {
        if (pit == null) return;
        try { elastic.method(org.springframework.http.HttpMethod.DELETE).uri("/_pit").body(Map.of("id", pit)).retrieve().toBodilessEntity(); }
        catch (RestClientException ignored) { /* The snapshot expires automatically. */ }
    }

    private static Map<String, String> snapshot(String id) {
        return Map.of("id", id, "keep_alive", PERSISTENCE);
    }

    private JsonNode execute(Map<String, Object> body) {
        var response = elastic.post().uri("/_search?allow_partial_search_results=false").body(body).retrieve().body(JsonNode.class);
        if (response == null || response.path("timed_out").asBoolean() || response.path("_shards").path("failed").asInt() > 0) {
            throw new RestClientException("Search request did not complete");
        }
        return response;
    }

    private static ContentController.Card matchedCard(JsonNode hit, Map<String, ContentController.Card> cards) {
        var card = cards.get(hit.path("_id").asString());
        if (card == null || !card.detailRevision().equals(hit.path("_source").path("detail_revision").asString())) return null;
        return new ContentController.Card(card.contentId(), card.title(), card.sourceType(), card.contentDate(),
                card.publishedAt(), card.publisher(), card.sourceCoverage(), card.previewText(), card.detailRevision(),
                highlights(hit.path("highlight")), card.directionalImpacts());
    }

    private Map<String, Object> request(String query, String sort, ContentController.Filters fields, String pit, JsonNode values,
                                        int size, boolean trackTotal) {
        var filters = new ArrayList<Map<String, Object>>();
        var dates = new LinkedHashMap<String, String>();
        if (fields.from() != null) dates.put("gte", fields.from().toString());
        if (fields.to() != null) dates.put("lt", fields.to().toString());
        if (!dates.isEmpty()) filters.add(Map.of("range", Map.of("content_date", dates)));
        if (!fields.sourceTypes().isEmpty()) filters.add(Map.of("terms", Map.of("source_type", fields.sourceTypes())));
        if (fields.publisherId() != null) filters.add(term("publisher_id", fields.publisherId()));
        if (fields.direction() != null || fields.hasDirection()) {
            var impacts = new ArrayList<Map<String, Object>>();
            if (fields.assetId() != null) impacts.add(term("impacts.asset_id", fields.assetId()));
            if (fields.direction() != null) impacts.add(term("impacts.direction", fields.direction()));
            if (fields.hasDirection()) impacts.add(Map.of("terms", Map.of("impacts.direction", ContentController.DIRECTIONAL)));
            filters.add(Map.of("nested", Map.of("path", "impacts", "score_mode", "none", "query", Map.of("bool", Map.of("filter", impacts)))));
        } else if (fields.assetId() != null) {
            filters.add(term("asset_ids", fields.assetId()));
        }
        var order = new ArrayList<Map<String, String>>();
        if (sort.equals("relevance")) order.add(Map.of("_score", "desc"));
        order.add(Map.of("content_date", "desc"));
        order.add(Map.of("content_id", "desc"));
        order.add(Map.of("_shard_doc", "asc"));
        var highlighted = new HashMap<String, Map<String, Integer>>();
        FIELDS.forEach(field -> highlighted.put(field, Map.of("number_of_fragments", field.equals("title") ? 0 : 1, "fragment_size", 96)));
        var request = new HashMap<String, Object>();
        request.put("query", Map.of("bool", Map.of("must", Map.of("multi_match", Map.of("query", query,
                "fields", List.of("title^3", "summary^2", "body", "ocr_text"), "type", "phrase")), "filter", filters)));
        request.put("highlight", Map.of("fields", highlighted, "pre_tags", List.of(String.valueOf(OPEN_MARK)), "post_tags", List.of(String.valueOf(CLOSE_MARK))));
        request.put("pit", snapshot(pit));
        request.put("sort", order);
        request.put("size", size);
        request.put("timeout", SEARCH_TIMEOUT);
        request.put("track_total_hits", trackTotal);
        request.put("_source", List.of("detail_revision"));
        if (values != null) request.put("search_after", values);
        return request;
    }

    private Map<String, ContentController.Card> cards(JsonNode hits) {
        var ids = new ArrayList<BigInteger>();
        for (JsonNode hit : hits) {
            String id = hit.path("_id").asString();
            if (ContentController.validId(id)) ids.add(new BigInteger(id));
        }
        var cards = new HashMap<String, ContentController.Card>();
        if (!ids.isEmpty()) {
            mysql.sql(ContentController.ARTICLE + " WHERE i.content_id IN (:ids)").param("ids", ids)
                    .query((row, index) -> ContentController.card(row, List.of())).list().forEach(card -> cards.put(card.contentId(), card));
        }
        return cards;
    }

    private static List<ContentController.Highlight> highlights(JsonNode highlights) {
        var result = new ArrayList<ContentController.Highlight>();
        for (String field : FIELDS) {
            for (JsonNode snippet : highlights.path(field)) {
                var segments = new ArrayList<ContentController.Segment>();
                String value = snippet.asString();
                int start = 0;
                boolean marked = false;
                for (int index = 0; index < value.length(); index++) {
                    char current = value.charAt(index);
                    if (current != OPEN_MARK && current != CLOSE_MARK) continue;
                    if (index > start) segments.add(new ContentController.Segment(value.substring(start, index), marked));
                    marked = current == OPEN_MARK;
                    start = index + 1;
                }
                if (start < value.length()) segments.add(new ContentController.Segment(value.substring(start), marked));
                result.add(new ContentController.Highlight(field, segments));
            }
        }
        return result;
    }

    private static Map<String, Object> term(String field, String value) {
        return Map.of("term", Map.of(field, value));
    }

    private static ResponseStatusException unavailable() {
        return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Content search is unavailable");
    }

    record SearchCursor(String query, String sort, ContentController.Filters filters, String pit, JsonNode values) {}
    record SearchPage(List<ContentController.Card> items, SearchCursor next, long totalCount) {}
}
