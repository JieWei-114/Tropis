package dev.tropis.flink.jobs;

import dev.tropis.flink.lake.TrackingRows;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.java.utils.ParameterTool;
import org.apache.flink.connector.pulsar.source.PulsarSource;
import org.apache.flink.connector.pulsar.source.PulsarSourceBuilder;
import org.apache.flink.connector.pulsar.source.enumerator.cursor.StartCursor;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.table.data.RowData;
import org.apache.hadoop.conf.Configuration;
import org.apache.iceberg.Table;
import org.apache.iceberg.catalog.TableIdentifier;
import org.apache.iceberg.flink.CatalogLoader;
import org.apache.iceberg.flink.FlinkSchemaUtil;
import org.apache.iceberg.flink.TableLoader;
import org.apache.iceberg.flink.sink.IcebergSink;
import org.apache.pulsar.client.impl.auth.AuthenticationToken;

import java.util.HashMap;
import java.util.Map;

/**
 * Flink job: Pulsar `tracking-events` -> Iceberg `bronze.tracking_events`.
 *
 * It reads the bus directly: tracking is published straight to it and never
 * passes the outbox, so Debezium cannot see it.
 *
 * A row is in the table once its checkpoint completes, and exactly once while
 * the job recovers from its own checkpoints: the files written since the last
 * one are not in any snapshot, so nobody reads them. A job submitted anew has
 * no checkpoint and may write again what it wrote last; silver removes that by
 * event_id. The checkpoint interval is a trade: rows show up that much later,
 * and each one leaves at least one small file to compact.
 *
 * Settings come from the environment, all required but PULSAR_TOKEN: arguments
 * are shown in the Flink UI. Only --env (part of the subscription's name) is
 * an argument.
 */
public class TrackingToLakeJob {

    static final TableIdentifier TABLE = TableIdentifier.of("bronze", "tracking_events");
    private static final long CHECKPOINT_MS = 60_000;

    public static void main(String[] args) throws Exception {
        Map<String, String> settings = System.getenv();
        String name = JobConfig.environmentName(ParameterTool.fromArgs(args));
        long interval = Long.parseLong(settings.getOrDefault("LAKE_CHECKPOINT_MS", String.valueOf(CHECKPOINT_MS)));

        StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.enableCheckpointing(interval);

        TableLoader tables = TableLoader.fromCatalog(catalog(settings), TABLE);
        tables.open();
        Table table = tables.loadTable();

        DataStream<RowData> rows = env.fromSource(
                source(settings, name, new TrackingRows(FlinkSchemaUtil.convert(table.schema()),
                        required(settings, "LAKE_PERSON_KEY"))),
                WatermarkStrategy.noWatermarks(), "Pulsar: tracking-events").uid("tracking-source");
        IcebergSink.forRowData(rows).table(table).tableLoader(tables).uidSuffix("tracking").append();
        env.execute("TrackingToLakeJob-" + name);
    }

    static CatalogLoader catalog(Map<String, String> settings) {
        Map<String, String> p = new HashMap<>();
        p.put("uri", required(settings, "POLARIS_URL") + "/api/catalog");
        p.put("oauth2-server-uri", required(settings, "POLARIS_URL") + "/api/catalog/v1/oauth/tokens");
        p.put("warehouse", "lake");
        p.put("credential", "flink:" + required(settings, "LAKE_FLINK_SECRET"));
        p.put("scope", "PRINCIPAL_ROLE:ALL");
        p.put("io-impl", "org.apache.iceberg.aws.s3.S3FileIO");
        p.put("s3.endpoint", required(settings, "S3_URL"));
        p.put("s3.path-style-access", "true");
        p.put("s3.access-key-id", required(settings, "AWS_ACCESS_KEY_ID"));
        p.put("s3.secret-access-key", required(settings, "AWS_SECRET_ACCESS_KEY"));
        p.put("client.region", required(settings, "AWS_REGION"));
        return CatalogLoader.rest("lake", new Configuration(false), p);
    }

    private static PulsarSource<RowData> source(Map<String, String> settings, String name, TrackingRows rows) {
        PulsarSourceBuilder<RowData> source = PulsarSource.<RowData>builder()
                .setServiceUrl(required(settings, "PULSAR_URL"))
                .setAdminUrl(required(settings, "PULSAR_ADMIN_URL"))
                .setTopics("persistent://public/default/tracking-events")
                // Used only when the subscription is created.
                .setStartCursor(StartCursor.earliest())
                .setDeserializationSchema(rows)
                .setSubscriptionName("flink-tracking-lake-" + name);
        String token = settings.getOrDefault(JobConfig.PULSAR_TOKEN_ENV, "");
        if (!token.isEmpty()) source.setAuthentication(AuthenticationToken.class.getName(), "token:" + token);
        return source.build();
    }

    static String required(Map<String, String> settings, String key) {
        String v = settings.get(key);
        if (v == null || v.isBlank()) throw new IllegalArgumentException("Missing environment variable " + key);
        return v;
    }
}
