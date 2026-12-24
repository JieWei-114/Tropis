# Spark with what the lake needs, serving Spark Connect: the jobs (*.py) are
# thin clients that Airflow runs.
FROM apache/spark:4.3.0-java21-python3

ADD --chmod=644 --checksum=sha256:23ec70e651d69b6e761a1a3fed2fcff749c99a97c39696087d7ca8177ef2a2a2 \
  https://repo1.maven.org/maven2/com/clickhouse/clickhouse-jdbc/0.11.3/clickhouse-jdbc-0.11.3-all.jar /opt/spark/jars/
ADD --chmod=644 --checksum=sha256:dd7e49ffa4ac9b215bed846581991259e3aec9bb2fa08d6cec029c46cd66d957 \
  https://repo1.maven.org/maven2/org/apache/iceberg/iceberg-aws-bundle/1.12.0/iceberg-aws-bundle-1.12.0.jar /opt/spark/jars/
ADD --chmod=644 --checksum=sha256:3123c3798af642dd537230923548e013ef41cc28b6626e5225808cf5670a0f82 \
  https://repo1.maven.org/maven2/org/apache/iceberg/iceberg-spark-runtime-4.1_2.13/1.12.0/iceberg-spark-runtime-4.1_2.13-1.12.0.jar /opt/spark/jars/
ADD --chmod=644 --checksum=sha256:15196d117c76aa887dd278e0ea3cbf577852debbd2288a032f1cba66e18a563d \
  https://repo1.maven.org/maven2/io/openlineage/openlineage-spark_2.13/1.56.0/openlineage-spark_2.13-1.56.0.jar /opt/spark/jars/

# Out of what the base image brings, what CI's scan calls critical: its Netty
# is replaced with a patched one, and Derby (Hive's local store, not used
# here), the shell's own copies, the kernel headers and other systems'
# libraries go. Look again
# whenever the base image moves.
COPY spark/netty.sha256 /tmp/netty.sha256
USER root
RUN apt-get update && apt-get upgrade -y && apt-get purge -y linux-libc-dev && rm -rf /var/lib/apt/lists/* \
  && cd /opt/spark/jars && rm -rf connect-repl derby*.jar netty-*-4.2.7.Final*.jar netty-*-osx-*.jar netty-*-windows-*.jar \
  && while read -r _ jar; do \
       curl -sSfLO "https://repo1.maven.org/maven2/io/netty/${jar%%-4.2*}/4.2.17.Final/$jar" || exit 1; \
     done < /tmp/netty.sha256 \
  && sha256sum -c --quiet /tmp/netty.sha256 && chmod 644 netty-*.jar
USER spark

COPY spark/start.sh /opt/tropis/start.sh

ENTRYPOINT ["bash", "/opt/tropis/start.sh"]
