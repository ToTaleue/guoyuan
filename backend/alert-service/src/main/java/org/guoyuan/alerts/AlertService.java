package org.guoyuan.alerts;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.context.annotation.Bean;
import tools.jackson.databind.ObjectMapper;

@SpringBootApplication
@EnableScheduling
public class AlertService {
    @Bean
    Policy policy(ObjectMapper json) throws Exception {
        return Policy.load(json, System.getenv().getOrDefault("ALERT_PROFILE", "balanced"),
                "demo".equals(System.getenv("REPLAY_MODE")), Path.of("/rules"));
    }

    public static void main(String[] args) throws Exception {
        var app = new SpringApplication(AlertService.class);
        app.setDefaultProperties(Map.of("spring.datasource.password",
                Files.readString(Path.of("/run/guoyuan/alerts_mysql")).strip()));
        app.run(args);
    }
}
