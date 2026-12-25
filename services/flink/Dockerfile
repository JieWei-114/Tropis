# The Flink jobs with the Flink they run on, for Kubernetes (data/k8s). One
# image for every job: the FlinkDeployment names the class.
#   docker build -f services/flink/Dockerfile .
# What the build downloads, in a layer of its own: a change to the jobs does not
# download it again, and CI keeps it between runs (Maven Central limits shared
# runners, 429). A build without the jobs fetches exactly what the real one uses.
FROM maven:3.9-eclipse-temurin-17 AS dependencies
WORKDIR /src
COPY proto proto
COPY services/flink/.mvn services/flink/.mvn
COPY services/flink/pom.xml services/flink/
RUN mvn -q -f services/flink/pom.xml package -DskipTests && rm -rf services/flink/target

FROM dependencies AS build
COPY services/flink/src services/flink/src
RUN mvn -q -f services/flink/pom.xml package -DskipTests

FROM flink:1.20.6-java17
# Checkpoints and savepoints go to S3.
RUN mkdir -p plugins/s3-fs-hadoop usrlib && cp opt/flink-s3-fs-hadoop-*.jar plugins/s3-fs-hadoop/ \
  && rm -rf examples && chown -R flink:flink plugins usrlib \
  && apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=flink:flink /src/services/flink/target/flink-jobs-0.0.1.jar usrlib/flink-jobs.jar
USER flink
