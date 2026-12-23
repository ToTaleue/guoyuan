FROM eclipse-temurin:17-jre
WORKDIR /app
ADD https://github.com/alibaba/Sentinel/releases/download/1.8.9/sentinel-dashboard-1.8.9.jar dashboard.jar
ENTRYPOINT ["java", "-Dserver.port=8080", "-jar", "dashboard.jar"]
