package org.guoyuan.features;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.apache.catalina.connector.Connector;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.tomcat.servlet.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class FeatureService {
    // The host-mapped demo listener must never serve the workbench API.
    @Bean
    WebServerFactoryCustomizer<TomcatServletWebServerFactory> privateListener(
            @Value("${guoyuan.features.port:0}") int port) {
        return factory -> {
            if (port == 0) return;
            if (port < 1 || port > 65535 || factory.getPort() == port)
                throw new IllegalStateException("A distinct private feature port is required");
            Connector connector = new Connector();
            connector.setPort(port);
            factory.addAdditionalConnectors(connector);
        };
    }

    public static void main(String[] args) throws Exception {
        var application = new SpringApplication(FeatureService.class);
        String redis = Files.readString(Path.of("/run/guoyuan/redis")).strip();
        application.setDefaultProperties(Map.of(
                "spring.data.redis.password", redis,
                "spring.threads.virtual.enabled", "true",
                "server.error.include-message", "never",
                "logging.level.org.apache.kafka", "WARN"));
        application.run(args);
    }
}
