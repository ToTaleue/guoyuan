package com.guoyuan.market.data;

import java.net.URI;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class OpenMetadataUrlsTest {
    @Test
    void preservesSubPathAndAbsoluteOrigins() {
        assertThat(OpenMetadataUrls.lineage("/openmetadata", "dwd_asset_daily"))
                .isEqualTo(URI.create("/openmetadata/table/guoyuan_clickhouse.default.guoyuan_data.dwd_asset_daily/lineage"));
        assertThat(OpenMetadataUrls.lineage("/openmetadata/", "dwd_calendar_release"))
                .isEqualTo(URI.create("/openmetadata/table/guoyuan_clickhouse.default.guoyuan_data.dwd_calendar_release/lineage"));
        assertThat(OpenMetadataUrls.lineage("http://metadata.test", "dwd_indicator_value"))
                .isEqualTo(URI.create("http://metadata.test/table/guoyuan_clickhouse.default.guoyuan_data.dwd_indicator_value/lineage"));
    }
}
