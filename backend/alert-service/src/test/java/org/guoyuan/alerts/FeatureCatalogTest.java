package org.guoyuan.alerts;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class FeatureCatalogTest {
    @Test void dictionaryIsCompleteAndHasTheFrozenModelAndPolicyVersions() throws Exception {
        var versions = FeatureCatalog.definitions(new ObjectMapper());
        assertEquals(11, versions.required("guoyuan-daily-v1").size());
        assertEquals(13, versions.required("guoyuan-indicators-v1").size());
        assertEquals(9, versions.required("guoyuan-groups-v1").size());
        assertEquals(7, versions.required("guoyuan-events-v1").size());
        assertEquals(Policy.FIELDS.size(), versions.required("guoyuan-daily-v1/" + Policy.VERSION).size());
    }
}
