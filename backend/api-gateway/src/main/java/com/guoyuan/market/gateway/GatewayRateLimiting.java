package com.guoyuan.market.gateway;

import java.util.Set;

import com.alibaba.csp.sentinel.adapter.gateway.common.rule.GatewayFlowRule;
import com.alibaba.csp.sentinel.adapter.gateway.common.rule.GatewayRuleManager;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration(proxyBeanMethods = false)
class GatewayRateLimiting {

    @Bean
    ApplicationRunner gatewayRateLimitRules(@Value("${guoyuan.rate-limit.login-qps}") double loginQps,
                                            @Value("${guoyuan.rate-limit.auth-qps}") double authQps,
                                            @Value("${guoyuan.rate-limit.data-qps}") double dataQps) {
        return args -> GatewayRuleManager.loadRules(Set.of(
                new GatewayFlowRule("auth-login").setCount(loginQps),
                new GatewayFlowRule("auth-service").setCount(authQps),
                new GatewayFlowRule("data-service").setCount(dataQps),
                new GatewayFlowRule("replay-feed").setCount(dataQps),
                new GatewayFlowRule("replay-news").setCount(dataQps),
                new GatewayFlowRule("replay-control").setCount(authQps)));
    }
}
