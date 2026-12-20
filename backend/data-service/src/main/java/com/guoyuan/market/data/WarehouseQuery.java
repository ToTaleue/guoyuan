package com.guoyuan.market.data;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Repository;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

@Repository
class WarehouseQuery {
    private final RestClient clickhouse;

    WarehouseQuery(@Value("${guoyuan.clickhouse.url}") String url,
                @Value("${guoyuan.clickhouse.database}") String database,
                @Value("${guoyuan.clickhouse.username}") String username,
                @Value("${guoyuan.clickhouse.password}") String password) {
        var http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
        var requestFactory = new JdkClientHttpRequestFactory(http);
        requestFactory.setReadTimeout(Duration.ofSeconds(5));
        this.clickhouse = RestClient.builder().baseUrl(url).requestFactory(requestFactory)
                .defaultHeaders(headers -> {
                    headers.setBasicAuth(username, password);
                    headers.set("X-ClickHouse-Database", database);
                })
                .build();
    }

    <T> T query(String sql, Map<String, ?> parameters, Class<T> responseType) {
        T response = clickhouse.post().uri(uri -> {
            uri.path("/");
            parameters.keySet().forEach(name -> uri.queryParam("param_" + name, "{" + name + "}"));
            return uri.build(parameters);
        }).contentType(MediaType.TEXT_PLAIN).body(sql).retrieve().body(responseType);
        if (response == null) {
            throw new RestClientException("Empty ClickHouse response");
        }
        return response;
    }

}
