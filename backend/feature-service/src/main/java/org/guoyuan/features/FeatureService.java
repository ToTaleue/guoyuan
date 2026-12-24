package org.guoyuan.features;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class FeatureService {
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
