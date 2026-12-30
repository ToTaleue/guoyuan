package com.guoyuan.market.data;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.math.BigInteger;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.GZIPInputStream;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.InputStreamResource;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/data/content")
class ContentController {
    static final String ARTICLE = """
            SELECT i.content_id, i.title, i.source_type, i.content_date, i.published_at, i.source_coverage,
                   i.detail_revision, i.detail_object_key, i.summary, i.extraction_version, i.context_status,
                   i.source_file_id, i.source_locator, i.source_url, s.source_name,
                   p.publisher_id, p.display_name, a.publisher_id AS author_id, a.display_name AS author_name,
                   COALESCE(i.summary, e.excerpt) AS preview_text
            FROM dwd_content_item i
            LEFT JOIN dim_publisher p ON p.publisher_id=i.publisher_id
            LEFT JOIN dim_publisher a ON a.publisher_id=i.author_id
            LEFT JOIN source_file s ON s.source_file_id=i.source_file_id
            LEFT JOIN content_source_excerpt e ON e.content_id=i.content_id AND e.detail_revision=i.detail_revision
            """;
    private static final Logger LOG = LoggerFactory.getLogger(ContentController.class);
    private static final int MAX_DETAIL = 8 * 1024 * 1024;
    private static final Set<String> SOURCES = Set.of("news", "x_post", "wechat", "research_report");
    private static final Set<String> DIRECTIONS = Set.of("bullish", "bearish", "neutral", "unknown");
    static final List<String> DIRECTIONAL = List.of("bullish", "bearish");
    private static final Map<String, String> IMAGE_TYPES = Map.of("png", "image/png", "jpg", "image/jpeg", "jpeg", "image/jpeg", "webp", "image/webp", "gif", "image/gif");
    private final JdbcClient mysql;
    private final S3Client archive;
    private final ObjectMapper json;
    private final ContentSearch search;

    ContentController(JdbcClient mysql, S3Client archive, ObjectMapper json, ContentSearch search) {
        this.mysql = mysql;
        this.archive = archive;
        this.json = json;
        this.search = search;
    }

    @GetMapping
    @Transactional(readOnly = true)
    Page list(@RequestParam(required = false) LocalDate from, @RequestParam(required = false) LocalDate to,
              @RequestParam(required = false) List<String> sourceType, @RequestParam(required = false) String publisherId,
              @RequestParam(required = false) String assetId, @RequestParam(required = false) String direction,
              @RequestParam(defaultValue = "false") boolean hasDirection,
              @RequestParam(defaultValue = "20") int limit, @RequestParam(required = false) String cursor,
              @RequestParam(required = false) Integer page) {
        var filter = filters(from, to, sourceType, publisherId, assetId, direction, hasDirection, limit);
        long offset = pageOffset(page, limit, cursor);
        var after = readCursor(cursor, BrowseCursor.class);
        var parameters = new HashMap<String, Object>();
        var where = new StringBuilder(" WHERE 1=1");
        if (from != null) { where.append(" AND i.content_date>=:from"); parameters.put("from", from); }
        if (to != null) { where.append(" AND i.content_date<:to"); parameters.put("to", to); }
        if (!filter.sourceTypes().isEmpty()) { where.append(" AND i.source_type IN (:types)"); parameters.put("types", filter.sourceTypes()); }
        if (publisherId != null) { where.append(" AND i.publisher_id=CAST(:publisher AS UNSIGNED)"); parameters.put("publisher", publisherId); }
        if (assetId != null || hasDirection) {
            where.append(" AND EXISTS (SELECT 1 FROM dwd_content_asset_impact x WHERE x.content_id=i.content_id");
            if (assetId != null) { where.append(" AND x.asset_id=CAST(:asset AS UNSIGNED)"); parameters.put("asset", assetId); }
            if (direction != null) { where.append(" AND x.direction=:direction"); parameters.put("direction", direction); }
            if (hasDirection) { where.append(" AND x.direction IN (:directional)"); parameters.put("directional", DIRECTIONAL); }
            where.append(')');
        }
        if (after != null && (!filter.equals(after.filters()) || after.date() == null || !validId(after.id()))) {
            throw bad("Cursor does not match filters");
        }
        long totalCount = mysql.sql("SELECT COUNT(*) FROM dwd_content_item i" + where).params(parameters).query(Long.class).single();
        if (offset >= totalCount) return new Page(List.of(), null, totalCount);
        var sql = new StringBuilder(ARTICLE).append(where);
        if (after != null) {
            sql.append(" AND (i.content_date<:day OR (i.content_date=:day AND i.content_id<CAST(:id AS UNSIGNED)))");
            parameters.put("day", after.date()); parameters.put("id", after.id());
        }
        sql.append(" ORDER BY i.content_date DESC, i.content_id DESC LIMIT :count");
        parameters.put("count", page == null ? limit + 1 : limit);
        if (offset > 0) {
            sql.append(" OFFSET :offset");
            parameters.put("offset", offset);
        }
        var cards = mysql.sql(sql.toString()).params(parameters).query((row, index) -> card(row, List.of())).list();
        if (cards.size() <= limit) return new Page(withDirectionalImpacts(cards), null, totalCount);
        var last = cards.get(limit - 1);
        return new Page(withDirectionalImpacts(cards.subList(0, limit)),
                cursor(new BrowseCursor(filter, last.contentDate(), last.contentId())), totalCount);
    }

    @GetMapping("/search")
    Page search(@RequestParam String q, @RequestParam(required = false) LocalDate from, @RequestParam(required = false) LocalDate to,
                @RequestParam(required = false) List<String> sourceType, @RequestParam(required = false) String publisherId,
                @RequestParam(required = false) String assetId, @RequestParam(required = false) String direction,
                @RequestParam(defaultValue = "false") boolean hasDirection,
                @RequestParam(defaultValue = "relevance") String sort, @RequestParam(defaultValue = "20") int limit,
                @RequestParam(required = false) String cursor, @RequestParam(required = false) Integer page) {
        String query = q.strip();
        if (query.isEmpty() || query.codePointCount(0, query.length()) > 200) throw bad("Invalid search query");
        if (!Set.of("relevance", "recent").contains(sort)) throw bad("Invalid search order");
        var filter = filters(from, to, sourceType, publisherId, assetId, direction, hasDirection, limit);
        long offset = pageOffset(page, limit, cursor);
        var result = page == null ? search.query(query, sort, filter, readCursor(cursor, ContentSearch.SearchCursor.class))
                : search.numberedPage(query, sort, filter, offset);
        return new Page(withDirectionalImpacts(result.items()), result.next() == null ? null : cursor(result.next()), result.totalCount());
    }

    private List<Card> withDirectionalImpacts(List<Card> cards) {
        if (cards.isEmpty()) return cards;
        var ids = cards.stream().map(card -> new BigInteger(card.contentId())).toList();
        var impacts = new HashMap<String, List<DirectionalImpact>>();
        mysql.sql("""
                SELECT content_id, asset_mention, direction, statement_type
                FROM dwd_content_asset_impact
                WHERE content_id IN (:ids) AND direction IN (:directions)
                GROUP BY content_id, asset_mention, direction, statement_type
                ORDER BY MIN(impact_id)
                """).param("ids", ids).param("directions", DIRECTIONAL).query(row -> {
            impacts.computeIfAbsent(row.getString("content_id"), ignored -> new ArrayList<>())
                    .add(new DirectionalImpact(row.getString("asset_mention"), row.getString("direction"), row.getString("statement_type")));
        });
        return cards.stream().map(card -> new Card(card.contentId(), card.title(), card.sourceType(), card.contentDate(),
                card.publishedAt(), card.publisher(), card.sourceCoverage(), card.previewText(), card.detailRevision(),
                card.highlights(), impacts.getOrDefault(card.contentId(), List.of()))).toList();
    }

    @GetMapping("/publishers")
    List<Publisher> publishers() {
        return mysql.sql("""
                SELECT p.publisher_id, p.display_name FROM dim_publisher p
                WHERE EXISTS (SELECT 1 FROM dwd_content_item i WHERE i.publisher_id=p.publisher_id)
                ORDER BY p.display_name,p.publisher_id
                """).query((row, index) -> publisher(row, "publisher_id", "display_name")).list();
    }

    @GetMapping("/{id}")
    Detail detail(@PathVariable String id) throws IOException {
        var item = item(id);
        var document = document(item.objectKey());
        String kind = document.path("summary_kind").asString(null);
        if (kind == null && item.summary() != null && item.extracted()) kind = "ai_summary";
        var sections = new ArrayList<Section>();
        for (JsonNode section : document.path("sections")) {
            sections.add(new Section(section.path("section_id").asString(), section.path("text").asString(),
                    item.card().sourceType().equals("research_report") && section.path("section_id").asString().equals("body") ? "markdown" : "text"));
        }
        var images = new ArrayList<Image>();
        var rawImages = document.path("images");
        for (int index = 0; index < rawImages.size(); index++) {
            var image = rawImages.path(index);
            if (imageKey(image) == null) continue;
            var regions = new ArrayList<Region>();
            for (JsonNode region : image.path("regions")) {
                regions.add(new Region(region.path("region_id").asString(), region.path("text").asString()));
            }
            images.add(new Image(index, image.path("alt").asString(null), regions,
                    "/api/data/content/" + id + "/images/" + index + "?revision=" + item.card().detailRevision()));
        }
        var impacts = new ArrayList<Impact>();
        for (JsonNode impact : document.path("impacts")) {
            var ref = impact.path("evidence_ref");
            var span = new ArrayList<Integer>();
            ref.path("char_span").forEach(value -> span.add(value.asInt()));
            impacts.add(new Impact(impact.path("asset_id").asString(null), impact.path("asset_mention").asString(),
                    impact.path("direction").asString(), impact.path("statement_type").asString(), impact.path("evidence").asString(),
                    impact.path("attribution").asString(null), impact.path("condition_text").asString(null), impact.path("horizon_text").asString(null),
                    new EvidenceRef(ref.path("section_id").asString(), span, ref.path("image_id").asString(null),
                            ref.path("region_id").asString(null))));
        }
        var reconstructed = new ArrayList<ReconstructedSection>();
        for (JsonNode section : document.path("reconstructed_sections")) {
            reconstructed.add(new ReconstructedSection(section.path("section_id").asString(),
                    section.path("title").asString(null), section.path("text").asString(), section.path("source_refs")));
        }
        var source = item.source();
        return new Detail(item.card(), item.author(), item.summary(), kind, item.context(), source, sections, images,
                reconstructed, impacts);
    }

    @GetMapping("/{id}/images/{imageId}")
    ResponseEntity<InputStreamResource> image(@PathVariable String id, @PathVariable int imageId,
                                              @RequestParam String revision) throws IOException {
        var item = item(id);
        if (!item.card().detailRevision().equals(revision)) throw new ResponseStatusException(HttpStatus.CONFLICT, "Content revision changed");
        var key = imageKey(document(item.objectKey()).path("images").path(imageId));
        if (key == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Content image not found");
        var stream = archive.getObject(object(key));
        String format = key.substring(key.lastIndexOf('.') + 1);
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(IMAGE_TYPES.get(format)))
                .header(HttpHeaders.CACHE_CONTROL, "private, max-age=300").header("X-Content-Type-Options", "nosniff")
                .body(new InputStreamResource(stream));
    }

    private Item item(String id) {
        if (!validId(id)) throw bad("Invalid content identifier");
        return mysql.sql(ARTICLE + " WHERE i.content_id=CAST(:id AS UNSIGNED)").param("id", id)
                .query((row, index) -> new Item(card(row, List.of()), row.getString("detail_object_key"), row.getString("summary"),
                        row.getString("extraction_version") != null, row.getString("context_status"), publisher(row, "author_id", "author_name"),
                        new Source(row.getString("source_file_id"), row.getString("source_name"), row.getString("source_locator"),
                                webUrl(row.getString("source_url")))))
                .optional().orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Content not found"));
    }

    private JsonNode document(String key) throws IOException {
        // The SDK's HTTP transport can already have decoded Content-Encoding: gzip.
        try (var data = new BufferedInputStream(archive.getObject(object(key)))) {
            data.mark(2);
            boolean compressed = data.read() == 0x1f && data.read() == 0x8b;
            data.reset();
            byte[] bytes;
            if (compressed) {
                try (var gzip = new GZIPInputStream(data)) {
                    bytes = gzip.readNBytes(MAX_DETAIL + 1);
                }
            } else {
                bytes = data.readNBytes(MAX_DETAIL + 1);
            }
            if (bytes.length > MAX_DETAIL) throw new IOException("Content detail exceeds size limit");
            JsonNode node = json.readTree(bytes);
            if (!node.isObject() || node.path("schema_version").asInt() != 1) throw new IOException("Unsupported content detail schema");
            return node;
        }
    }

    private static GetObjectRequest object(String key) {
        return GetObjectRequest.builder().bucket(ArchiveStorage.BUCKET).key(key).build();
    }

    private static String imageKey(JsonNode image) {
        String key = image.path("object_key").asString(null);
        if (key == null || image.path("content_role").asString().equals("decorative")) return null;
        return key.matches("raw/content-media/[a-f0-9]{64}\\.(png|jpg|jpeg|webp|gif)") ? key : null;
    }

    private static String webUrl(String url) {
        if (url == null) return null;
        try {
            var uri = URI.create(url);
            return uri.getHost() != null && ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme())) ? url : null;
        } catch (IllegalArgumentException invalid) {
            return null;
        }
    }

    static Card card(ResultSet row, List<Highlight> highlights) throws SQLException {
        var published = row.getObject("published_at", java.time.LocalDateTime.class);
        return new Card(row.getString("content_id"), row.getString("title"), row.getString("source_type"),
                row.getObject("content_date", LocalDate.class), published == null ? null : published.atOffset(ZoneOffset.UTC).toString(),
                publisher(row, "publisher_id", "display_name"), row.getString("source_coverage"), row.getString("preview_text"),
                row.getString("detail_revision"), highlights, List.of());
    }

    private static Publisher publisher(ResultSet row, String idColumn, String nameColumn) throws SQLException {
        String id = row.getString(idColumn);
        return id == null ? null : new Publisher(id, row.getString(nameColumn));
    }

    private static long pageOffset(Integer page, int limit, String cursor) {
        if (page == null) return 0;
        if (page < 1 || cursor != null) throw bad("Page must be positive and used without a cursor");
        return (page - 1L) * limit;
    }

    private static Filters filters(LocalDate from, LocalDate to, List<String> sources, String publisher, String asset, String direction, boolean hasDirection, int limit) {
        var types = sources == null ? List.<String>of() : sources.stream().distinct().sorted().toList();
        if (from != null && to != null && !from.isBefore(to)) throw bad("Invalid content date range");
        if (!SOURCES.containsAll(types) || limit < 1 || limit > 50) throw bad("Invalid content filters");
        if ((publisher != null && !validId(publisher)) || (asset != null && !validId(asset))) throw bad("Invalid filter identifier");
        if (direction != null && (asset == null || !DIRECTIONS.contains(direction))) throw bad("Direction requires a valid asset filter");
        return new Filters(from, to, types, publisher, asset, direction, hasDirection, limit);
    }

    static boolean validId(String value) {
        return value != null && value.matches("[1-9][0-9]{0,19}") &&
                (value.length() < 20 || value.compareTo("18446744073709551615") <= 0);
    }

    static ResponseStatusException bad(String detail) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, detail);
    }

    private <T> T readCursor(String value, Class<T> type) {
        if (value == null) return null;
        if (value.length() > 12000) throw bad("Invalid content cursor");
        try {
            T decoded = json.readValue(Base64.getUrlDecoder().decode(value), type);
            if (decoded == null) throw bad("Invalid content cursor");
            return decoded;
        } catch (IllegalArgumentException | JacksonException error) {
            throw bad("Invalid content cursor");
        }
    }

    private String cursor(Object value) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(json.writeValueAsString(value).getBytes(StandardCharsets.UTF_8));
    }

    @ExceptionHandler({DataAccessException.class, SdkException.class, IOException.class, JacksonException.class})
    ProblemDetail unavailable(Exception error) {
        LOG.warn("Content storage request failed: {}", error.getClass().getSimpleName());
        return ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, "Content storage is unavailable");
    }

    record Filters(LocalDate from, LocalDate to, List<String> sourceTypes, String publisherId, String assetId, String direction, boolean hasDirection, int limit) {}
    record BrowseCursor(Filters filters, LocalDate date, String id) {}
    record Publisher(String publisherId, String displayName) {}
    record Segment(String text, boolean matched) {}
    record Highlight(String field, List<Segment> segments) {}
    record DirectionalImpact(String assetMention, String direction, String statementType) {}
    record Card(String contentId, String title, String sourceType, LocalDate contentDate, String publishedAt, Publisher publisher,
                String sourceCoverage, String previewText, String detailRevision, List<Highlight> highlights, List<DirectionalImpact> directionalImpacts) {}
    record Page(List<Card> items, String nextCursor, long totalCount) {}
    record Source(String sourceId, String fileName, String locator, String originalUrl) {}
    record Section(String sectionId, String text, String format) {}
    record Region(String regionId, String text) {}
    record Image(int imageId, String alt, List<Region> regions, String url) {}
    record EvidenceRef(String sectionId, List<Integer> charSpan, String imageId, String regionId) {}
    record ReconstructedSection(String sectionId, String title, String text, JsonNode sourceRefs) {}
    record Impact(String assetId, String assetMention, String direction, String statementType, String evidence,
                  String attribution, String conditionText, String horizonText, EvidenceRef evidenceRef) {}
    record Detail(Card item, Publisher author, String summary, String summaryKind, String contextStatus, Source source,
                  List<Section> sections, List<Image> images, List<ReconstructedSection> reconstructedSections,
                  List<Impact> impacts) {}
    private record Item(Card card, String objectKey, String summary, boolean extracted, String context, Publisher author, Source source) {}
}
