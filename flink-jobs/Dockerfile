FROM maven:3.9.12-eclipse-temurin-17 AS build
WORKDIR /src
COPY pom.xml .
COPY src src
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package

FROM apache/flink:2.3.1-java17
COPY --from=build /src/target/daily-stream.jar /opt/flink/usrlib/daily-stream.jar
COPY stream.sh /opt/flink/stream.sh
ENTRYPOINT ["/bin/bash", "/opt/flink/stream.sh"]
