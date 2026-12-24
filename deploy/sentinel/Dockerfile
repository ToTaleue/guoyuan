FROM eclipse-temurin:17-jre
WORKDIR /app
COPY sentinel-dashboard-1.8.9.jar dashboard.jar
ENTRYPOINT ["java", "-Dserver.port=8080", "-jar", "dashboard.jar"]
