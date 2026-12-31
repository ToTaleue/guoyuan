FROM maven:3.9.12-eclipse-temurin-25 AS build
WORKDIR /src
COPY backend/feature-service/pom.xml .
COPY backend/feature-service/src src
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package

FROM eclipse-temurin:25-jre
WORKDIR /srv
COPY --from=build /src/target/feature-service.jar app.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/srv/app.jar"]
