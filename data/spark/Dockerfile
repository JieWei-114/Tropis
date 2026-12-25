# Spark with what the lake needs, serving Spark Connect: the jobs (*.py) are
# thin clients that Airflow runs.
FROM apache/spark:4.1.4-java21-python3

# The jars the lake needs, by checksum and path in Maven Central. It refuses CI's
# shared runners at times (429), so Google's copy of it is asked first.
#
# Out of what the base image brings, what CI's scan calls critical: its Netty
# is replaced with a patched one, and Derby (Hive's local store, not used
# here), the shell's own copies, the kernel headers and other systems'
# libraries go. Look again whenever the base image moves.
USER root
RUN --mount=type=bind,source=spark/jars.sha256,target=/tmp/jars.sha256 \
  cd /opt/spark/jars && rm -rf connect-repl derby*.jar netty-*-4.2.7.Final*.jar netty-*-osx-*.jar netty-*-windows-*.jar \
  && while read -r sum path; do \
       jar="${path##*/}"; \
       curl -sSfLo "$jar" "https://maven-central.storage-download.googleapis.com/maven2/$path" \
         || curl -sSfLo "$jar" --retry 5 "https://repo1.maven.org/maven2/$path" || exit 1; \
       echo "$sum  $jar" | sha256sum -c --quiet && chmod 644 "$jar" || exit 1; \
     done < /tmp/jars.sha256
RUN apt-get update && apt-get upgrade -y && apt-get purge -y linux-libc-dev && rm -rf /var/lib/apt/lists/*
USER spark

COPY spark/start.sh /opt/tropis/start.sh

ENTRYPOINT ["bash", "/opt/tropis/start.sh"]
