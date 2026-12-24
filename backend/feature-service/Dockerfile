FROM node:22-bookworm-slim AS web
WORKDIR /web
RUN npm install --global pnpm@11.25.0
COPY stream-frontend/package.json stream-frontend/pnpm-lock.yaml ./
RUN --mount=type=cache,target=/store pnpm install --frozen-lockfile --ignore-scripts --store-dir=/store
COPY stream-frontend/ .
COPY frontend/src/features /frontend/src/features
RUN pnpm build

FROM maven:3.9.12-eclipse-temurin-25 AS build
WORKDIR /src
COPY backend/feature-service/pom.xml .
COPY backend/feature-service/src src
COPY --from=web /web/dist src/main/resources/static
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package

FROM eclipse-temurin:25-jre
WORKDIR /srv
COPY --from=build /src/target/feature-service.jar app.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/srv/app.jar"]
