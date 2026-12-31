package com.guoyuan.market.data;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

class MarketGraphQLAuthorizationTest {
    private final DatasetController datasets = mock(DatasetController.class);
    private final DataQualityController quality = mock(DataQualityController.class);
    private final MarketGraphQL graphql = new MarketGraphQL(null, null, null, null, datasets, quality, "http://127.0.0.1:18765");

    @Test
    void datasetAndQualityQueriesRequireAdministrator() {
        for (Boolean admin : new Boolean[]{false, null}) {
            assertThatThrownBy(() -> graphql.datasets(admin)).isInstanceOf(ResponseStatusException.class)
                    .hasMessageContaining("403 FORBIDDEN");
            assertThatThrownBy(() -> graphql.dataQuality(admin)).isInstanceOf(ResponseStatusException.class)
                    .hasMessageContaining("403 FORBIDDEN");
        }
        verifyNoInteractions(datasets, quality);
        graphql.datasets(true);
        graphql.dataQuality(true);
        verify(datasets).datasets();
        verify(quality).report();
    }
}
