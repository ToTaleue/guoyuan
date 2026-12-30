package com.guoyuan.market.data;

import java.net.URI;

final class LineageUrls {
    private LineageUrls() {}

    static URI lineage(String table) {
        return URI.create("/lineage?table=" + table);
    }
}
