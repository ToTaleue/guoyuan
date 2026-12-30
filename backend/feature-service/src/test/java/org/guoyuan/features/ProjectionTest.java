package org.guoyuan.features;

import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ProjectionTest {
    private final Warehouse db = mock(Warehouse.class);
    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final Updates updates = mock(Updates.class);
    private final ObjectMapper json = new ObjectMapper();
    private final ReplayQuotes replay = mock(ReplayQuotes.class);
    private final Projection p = new Projection(db, redis, json, updates, replay);
    @SuppressWarnings("unchecked")
    private final ValueOperations<String,String> values = mock(ValueOperations.class);

    @BeforeEach
    void fixture() {
        when(redis.opsForValue()).thenReturn(values);
        when(db.latest()).thenReturn(List.of(json.readTree("{\"wind_code\":\"000300.SH\"}")));
    }

    @Test
    void hitSkipsClickHouse() {
        when(values.get(Projection.KEY)).thenReturn("[]");
        assertEquals("redis", p.latest().source());
        verifyNoInteractions(db);
    }

    @Test
    void missWritesWithTtlAndPublishesOnlyOnChange() {
        assertEquals("clickhouse", p.latest().source());
        p.project();
        verify(values, times(2)).set(Projection.KEY, "[{\"wind_code\":\"000300.SH\"}]", Projection.TTL);
        verify(updates, times(1)).publish(anyString(), anyList());
        when(db.latest()).thenReturn(List.of());
        p.project();
        verify(updates).publish("[]", List.of());
        assertNotNull(p.lastRefresh);
    }

    @Test
    void sameActivePartsSkipTheFullReadAndAChangedPartRefreshesIt() {
        var first = json.readTree("[[\"daily\",\"2025_1_1_0\"]]");
        var next = json.readTree("[[\"daily\",\"2025_1_2_1\"]]");
        when(db.replaySnapshotParts()).thenReturn(first, first, next);
        p.project();
        p.project();
        verify(db).latest();
        p.project();
        verify(db, times(2)).latest();
        verify(updates).publish(anyString(), anyList());
    }

    @Test
    void liveReplayReadsMemoryAndOfficialReadsKeepTheRedisContract() {
        when(replay.enabled()).thenReturn(true);
        var live = json.readTree("{\"trade_date\":\"2025-10-02\"}");
        when(replay.snapshot()).thenReturn(List.of(live));
        assertEquals(live, p.replayLatest().get(0));
        verifyNoInteractions(db, redis);

        when(values.get(Projection.KEY)).thenReturn("[{\"observations\":42,\"late_count\":1}]");
        assertEquals(42, p.marketLatest().assets().get(0).get("observations").asInt());
        assertEquals(1, p.marketLatest().assets().get(0).get("late_count").asInt());
    }

    @Test
    void onlyIdleOfficialPollingSlowsDownWithTheHotPath() {
        when(replay.enabled()).thenReturn(true);
        p.project();
        p.project();
        verify(db, times(1)).replaySnapshotParts();
        when(updates.hasMarketListeners()).thenReturn(true);
        p.project();
        verify(db, times(2)).replaySnapshotParts();
    }

    @Test
    void redisOutageDoesNotBlockHistoryFallback() {
        when(redis.opsForValue()).thenThrow(new IllegalStateException());
        var snap = p.latest();
        assertEquals("clickhouse", snap.source());
        assertEquals("000300.SH", snap.assets().get(0).get("wind_code").asString());
        assertFalse(p.redisUp);
        assertTrue(p.warehouseUp);
    }

    @Test
    void failedProjectionDoesNotReplaceCachedDataWithEmptyRows() {
        p.project();
        when(db.latest()).thenThrow(new IllegalStateException());
        p.project();
        assertFalse(p.warehouseUp);
        verify(values, times(1)).set(eq(Projection.KEY), anyString(), eq(Projection.TTL));
        assertThrows(IllegalStateException.class, p::latest);
    }
}
