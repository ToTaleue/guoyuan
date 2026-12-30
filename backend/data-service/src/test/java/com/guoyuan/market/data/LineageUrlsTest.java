package com.guoyuan.market.data;

import java.net.URI;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class LineageUrlsTest {
    @Test
    void buildsWorkbenchLineagePaths() {
        assertThat(LineageUrls.lineage("dwd_asset_daily"))
                .isEqualTo(URI.create("/lineage?table=dwd_asset_daily"));
        assertThat(LineageUrls.lineage("dwd_calendar_release"))
                .isEqualTo(URI.create("/lineage?table=dwd_calendar_release"));
        assertThat(LineageUrls.lineage("dwd_indicator_value"))
                .isEqualTo(URI.create("/lineage?table=dwd_indicator_value"));
    }
}
