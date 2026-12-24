FROM eclipse-temurin:25.0.5.1_2-jdk-resolute AS build
WORKDIR /workspace
COPY . .
RUN --mount=type=cache,target=/root/.m2 ./mvnw -B -ntp package

FROM eclipse-temurin:25.0.5.1_2-jre-resolute
ARG MODULE
WORKDIR /app
RUN mkdir /app/home && chown 10001:10001 /app/home
COPY --from=build /workspace/${MODULE}/target/${MODULE}.jar app.jar
ENV JAVA_TOOL_OPTIONS="-Duser.home=/app/home"
USER 10001:10001
ENTRYPOINT ["java", "-jar", "app.jar"]
