package com.guoyuan.market.data;

import java.net.URI;

final class OpenMetadataUrls {
    private OpenMetadataUrls() {}

    static URI lineage(String baseUrl, String table) {
        String normalized = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
        return URI.create(normalized).resolve("table/guoyuan_clickhouse.default.guoyuan_data." + table + "/lineage");
    }
}
