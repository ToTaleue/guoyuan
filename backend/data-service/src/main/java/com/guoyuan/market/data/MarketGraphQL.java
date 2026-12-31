package com.guoyuan.market.data;

import java.math.BigInteger;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import graphql.GraphQLError;
import graphql.analysis.MaxQueryComplexityInstrumentation;
import graphql.schema.DataFetchingEnvironment;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.graphql.data.method.annotation.Argument;
import org.springframework.graphql.data.method.annotation.ContextValue;
import org.springframework.graphql.data.method.annotation.GraphQlExceptionHandler;
import org.springframework.graphql.data.method.annotation.QueryMapping;
import org.springframework.graphql.execution.ErrorType;
import org.springframework.graphql.server.WebGraphQlInterceptor;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.server.ResponseStatusException;

@Controller
class MarketGraphQL {
    private final HistoricalPricesController prices;
    private final IndicatorController indicators;
    private final CalendarController calendar;
    private final ContentController content;
    private final DatasetController datasets;
    private final DataQualityController quality;
    private final RestClient features;

    MarketGraphQL(HistoricalPricesController prices, IndicatorController indicators, CalendarController calendar,
                  ContentController content, DatasetController datasets, DataQualityController quality,
                  @Value("${guoyuan.features.url}") String featureUrl) {
        this.prices = prices;
        this.indicators = indicators;
        this.calendar = calendar;
        this.content = content;
        this.datasets = datasets;
        this.quality = quality;
        var requests = new JdkClientHttpRequestFactory(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build());
        requests.setReadTimeout(Duration.ofSeconds(6));
        this.features = RestClient.builder().baseUrl(featureUrl).requestFactory(requests).build();
    }

    @Bean
    static MaxQueryComplexityInstrumentation marketQueryComplexity() {
        return new MaxQueryComplexityInstrumentation(200, (field, children) -> {
            if (field.getParentEnvironment() != null || field.getField().getName().startsWith("__")) {
                return 1 + children;
            }
            return 20 + children;
        });
    }

    @Bean
    static WebGraphQlInterceptor gatewayRoleContext() {
        return (request, chain) -> {
            boolean admin = "true".equals(request.getHeaders().getFirst("X-Guoyuan-Administrator"));
            request.configureExecutionInput((input, builder) -> builder.graphQLContext(Map.of("administrator", admin)).build());
            return chain.next(request);
        };
    }

    private static void requireAdmin(Boolean administrator) {
        if (!Boolean.TRUE.equals(administrator)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Administrator access required");
        }
    }

    @QueryMapping
    List<DatasetController.Dataset> datasets(@ContextValue(name = "administrator", required = false) Boolean administrator) {
        requireAdmin(administrator);
        return datasets.datasets();
    }

    @QueryMapping
    HistoricalPricesController.DailySeries dailyPrices(@Argument String assetId, @Argument String from,
                                                        @Argument String to, @Argument String batchId) {
        return prices.daily(id(assetId), date(from), date(to), batchId);
    }

    @QueryMapping
    List<IndicatorController.Indicator> indicators() {
        return indicators.indicators();
    }

    @QueryMapping
    IndicatorController.Observations indicatorObservations(@Argument String indicatorId, @Argument String from,
                                                            @Argument String to) {
        return indicators.observations(id(indicatorId), date(from), date(to));
    }

    @QueryMapping
    CalendarController.CalendarDay calendar(@Argument String date) {
        return calendar.day(date(date));
    }

    @QueryMapping
    ContentController.Page content(@Argument String from, @Argument String to, @Argument List<String> sourceTypes,
                                   @Argument String assetId, @Argument int limit, @Argument String cursor) {
        return content.list(date(from), date(to), sourceTypes, null, assetId, null, false, limit, cursor, null);
    }

    @QueryMapping
    DataQualityController.Report dataQuality(@ContextValue(name = "administrator", required = false) Boolean administrator) {
        requireAdmin(administrator);
        return quality.report();
    }

    @QueryMapping
    List<FeatureDay> featureHistory(@Argument String batchId, @Argument String assetId, @Argument String measure,
                                    @Argument String tradeDate, @Argument String before, @Argument int limit) {
        var params = new HashMap<String, Object>(Map.of("batchId", batchId, "assetId", assetId, "measure", measure, "limit", limit));
        if (tradeDate != null) params.put("tradeDate", tradeDate);
        if (before != null) params.put("before", before);
        return featureRows("history", params, FeatureDay[].class);
    }

    @QueryMapping
    List<MarketState> marketStates(@Argument String batchId, @Argument String from, @Argument String to) {
        return featureRows("states", Map.of("batchId", batchId, "from", from, "to", to), MarketState[].class);
    }

    private <T> List<T> featureRows(String path, Map<String, ?> params, Class<T[]> type) {
        try {
            var rows = features.get().uri(builder -> {
                builder.path("/api/features/v1/" + path);
                params.keySet().forEach(key -> builder.queryParam(key, "{" + key + "}"));
                return builder.build(params);
            }).retrieve().body(type);
            if (rows == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Feature service returned no data");
            return List.of(rows);
        } catch (RestClientResponseException error) {
            if (error.getStatusCode().is4xxClientError()) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid feature request");
            }
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Feature data is unavailable");
        }
    }

    private static LocalDate date(String value) {
        return value == null ? null : LocalDate.parse(value);
    }

    private static BigInteger id(String value) {
        if (!value.matches("[0-9]{1,20}")) throw new NumberFormatException("Invalid UInt64");
        return new BigInteger(value);
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record FeatureDay(String batchId, String assetId, String windCode, String measure, String tradeDate,
                      String value, String featureVersion, String indicatorVersion, String qualityStatus, Integer sampleCount,
                      String availableAt, String sourceAvailableAt, String stateName, String modelVersion,
                      Double volatility20, Double momentum20, Double drawdown20, Double ema12, Double ema26,
                      Double macdDif, Double macdDea, Double macdHist2x, Double rsi14,
                      Double bollingerUpper20, Double bollingerMid20, Double bollingerLower20) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record MarketState(String batchId, String assetId, String windCode, String measure, String tradeDate, String stateName) {}
}

@ControllerAdvice
class MarketGraphQLErrors {
    @GraphQlExceptionHandler({IllegalArgumentException.class, DateTimeParseException.class})
    GraphQLError invalid(RuntimeException error, DataFetchingEnvironment environment) {
        return GraphQLError.newError().errorType(ErrorType.BAD_REQUEST).message("Invalid query argument")
                .path(environment.getExecutionStepInfo().getPath()).location(environment.getField().getSourceLocation()).build();
    }

    @GraphQlExceptionHandler
    GraphQLError status(ResponseStatusException error, DataFetchingEnvironment environment) {
        var code = error.getStatusCode().value();
        var type = switch (code) {
            case 400, 409 -> ErrorType.BAD_REQUEST;
            case 403 -> ErrorType.FORBIDDEN;
            case 404 -> ErrorType.NOT_FOUND;
            default -> ErrorType.INTERNAL_ERROR;
        };
        return GraphQLError.newError().errorType(type).message(error.getReason()).extensions(Map.of("status", code))
                .path(environment.getExecutionStepInfo().getPath()).location(environment.getField().getSourceLocation()).build();
    }
}
