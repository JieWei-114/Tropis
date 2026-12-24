# The Flink jobs with the Flink they run on, for Kubernetes (data/k8s). One
# image for every job: the FlinkDeployment names the class.
#   docker build -f services/flink/Dockerfile .
FROM maven:3.10.2-eclipse-temurin-27 AS build
WORKDIR /src
COPY proto proto
COPY services/flink services/flink
RUN mvn -q -f services/flink/pom.xml package -DskipTests

FROM flink:1.20.6-java17
# Checkpoints and savepoints go to S3.
RUN mkdir -p plugins/s3-fs-hadoop usrlib && cp opt/flink-s3-fs-hadoop-*.jar plugins/s3-fs-hadoop/ \
  && rm -rf examples && chown -R flink:flink plugins usrlib \
  && apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=flink:flink /src/services/flink/target/flink-jobs-0.0.1.jar usrlib/flink-jobs.jar
USER flink
