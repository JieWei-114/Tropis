#!/bin/bash
# Starts the Spark Connect server on the lake's catalog. The secrets go into a
# file, not into arguments, which `ps` and the Spark UI show.
set -euo pipefail

umask 077
conf=$(mktemp)
cat > "$conf" <<EOF_CONF
spark.sql.extensions org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions
spark.sql.catalog.lake org.apache.iceberg.spark.SparkCatalog
spark.sql.catalog.lake.type rest
spark.sql.catalog.lake.uri $POLARIS_URL/api/catalog
spark.sql.catalog.lake.oauth2-server-uri $POLARIS_URL/api/catalog/v1/oauth/tokens
spark.sql.catalog.lake.warehouse lake
spark.sql.catalog.lake.credential spark:$LAKE_SPARK_SECRET
spark.sql.catalog.lake.scope PRINCIPAL_ROLE:ALL
spark.sql.catalog.lake.io-impl org.apache.iceberg.aws.s3.S3FileIO
spark.sql.catalog.lake.s3.endpoint $S3_URL
spark.sql.catalog.lake.s3.path-style-access true
spark.sql.catalog.lake.client.region $AWS_REGION
spark.redaction.regex (?i)secret|password|token|access[.]?key|credential
spark.sql.session.timeZone UTC
spark.sql.shuffle.partitions 8
spark.sql.artifact.isolation.enabled false
spark.connect.grpc.binding.address 0.0.0.0
EOF_CONF

# Lineage, where somebody collects it (OPENLINEAGE_URL).
if [ -n "${OPENLINEAGE_URL:-}" ]; then
  cat >> "$conf" <<EOF_CONF
spark.extraListeners io.openlineage.spark.agent.OpenLineageSparkListener
spark.openlineage.transport.type http
spark.openlineage.transport.url $OPENLINEAGE_URL
spark.openlineage.namespace spark
EOF_CONF
fi

exec /opt/spark/bin/spark-submit --properties-file "$conf" \
  --master "${SPARK_MASTER:-local[2]}" --driver-memory "${SPARK_MEMORY:-1g}" \
  --class org.apache.spark.sql.connect.service.SparkConnectServer --name lake spark-internal
