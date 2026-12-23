package com.guoyuan.market.data;

import java.math.BigInteger;
import java.net.http.HttpClient;
import java.time.Duration;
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
    private static final char OPEN_MARK = '\uE000';
    private static final char CLOSE_MARK = '\uE001';
    private static final List<String> FIELDS = List.of("title", "summary", "body", "ocr_text");
    private final JdbcClient mysql;
    private final RestClient elastic;

    ContentSearch(JdbcClient mysql, @Value("${guoyuan.content-search.url}") String url) {
        this.mysql = mysql;
        var requests = new JdkClientHttpRequestFactory(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1)).build());
        requests.setReadTimeout(Duration.ofSeconds(2));
        this.elastic = RestClient.builder().baseUrl(url).requestFactory(requests).build();
    }

    SearchPage query(String query, String sort, ContentController.Filters filters, SearchCursor after) {
        if (after != null && (!query.equals(after.query()) || !sort.equals(after.sort()) || !filters.equals(after.filters()) ||
                after.pit() == null || after.pit().isBlank() || after.values() == null || !after.values().isArray() ||
                after.values().size() != (sort.equals("relevance") ? 4 : 3))) {
            throw ContentController.bad("Search cursor does not match the query");
        }
        String pit = null;
        boolean keep = false;
        try {
            if (after == null) {
                var snapshot = elastic.post().uri("/" + ALIAS + "/_pit?keep_alive=" + PERSISTENCE)
                        .retrieve().body(JsonNode.class);
                pit = snapshot == null ? "" : snapshot.path("id").asString();
            } else {
                pit = after.pit();
            }
            if (pit.isBlank()) throw new RestClientException("Search snapshot unavailable");
            var items = new ArrayList<ContentController.Card>();
            JsonNode values = after == null ? null : after.values();
            int batchSize = filters.limit() + 1;
            for (int batch = 0; batch < 3; batch++) {
                var response = elastic.post().uri("/_search?allow_partial_search_results=false")
                        .body(request(query, sort, filters, pit, values, batchSize)).retrieve().body(JsonNode.class);
                if (response == null || response.path("timed_out").asBoolean() || response.path("_shards").path("failed").asInt() > 0) {
                    throw new RestClientException("Search request did not complete");
                }
                pit = response.path("pit_id").asString(pit);
                var hits = response.path("hits").path("hits");
                var cards = cards(hits);
                for (JsonNode hit : hits) {
                    if (items.size() == filters.limit()) {
                        keep = true;
                        return new SearchPage(items, new SearchCursor(query, sort, filters, pit, values));
                    }
                    values = hit.path("sort");
                    var card = cards.get(hit.path("_id").asString());
                    if (card != null && card.detailRevision().equals(hit.path("_source").path("detail_revision").asString())) {
                        items.add(new ContentController.Card(card.contentId(), card.title(), card.sourceType(), card.contentDate(),
                                card.publishedAt(), card.publisher(), card.sourceCoverage(), card.previewText(), card.detailRevision(),
                                highlights(hit.path("highlight")), card.directionalImpacts()));
                    }
                }
                if (hits.size() < batchSize) return new SearchPage(items, null);
            }
            keep = true;
            return new SearchPage(items, new SearchCursor(query, sort, filters, pit, values));
        } catch (RestClientResponseException error) {
            if (after != null && error.getStatusCode().value() == 404) {
                throw new ResponseStatusException(HttpStatus.GONE, "Search cursor expired");
            }
            throw unavailable();
        } catch (RestClientException error) {
            throw unavailable();
        } finally {
            if (!keep && pit != null && !pit.isBlank()) {
                try { elastic.method(org.springframework.http.HttpMethod.DELETE).uri("/_pit").body(Map.of("id", pit)).retrieve().toBodilessEntity(); }
                catch (RestClientException ignored) { /* The snapshot expires automatically. */ }
            }
        }
    }

    private Map<String, Object> request(String query, String sort, ContentController.Filters fields, String pit, JsonNode values, int size) {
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
        request.put("pit", Map.of("id", pit, "keep_alive", PERSISTENCE));
        request.put("sort", order);
        request.put("size", size);
        request.put("timeout", "900ms");
        request.put("track_total_hits", false);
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
    record SearchPage(List<ContentController.Card> items, SearchCursor next) {}
}
