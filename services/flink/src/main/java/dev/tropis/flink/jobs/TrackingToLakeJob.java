package dev.tropis.flink.jobs;

import dev.tropis.flink.lake.Lake;
import dev.tropis.flink.lake.Lineage;
import dev.tropis.flink.lake.TrackingRows;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.java.utils.ParameterTool;
import org.apache.flink.connector.pulsar.source.PulsarSource;
import org.apache.flink.connector.pulsar.source.PulsarSourceBuilder;
import org.apache.flink.connector.pulsar.source.enumerator.cursor.StartCursor;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.table.data.RowData;
import org.apache.iceberg.Table;
import org.apache.iceberg.flink.FlinkSchemaUtil;
import org.apache.iceberg.flink.TableLoader;
import org.apache.iceberg.flink.sink.IcebergSink;
import org.apache.pulsar.client.impl.auth.AuthenticationToken;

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
 * event_id.
 *
 * The one argument is --env, part of the subscription's name.
 */
public class TrackingToLakeJob {

    public static void main(String[] args) throws Exception {
        Map<String, String> settings = System.getenv();
        String name = JobConfig.environmentName(ParameterTool.fromArgs(args));
        StreamExecutionEnvironment env = Lake.environment(settings);

        TableLoader tables = Lake.bronze(settings, "tracking_events");
        tables.open();
        Table table = tables.loadTable();

        DataStream<RowData> rows = env.fromSource(
                source(settings, name, new TrackingRows(FlinkSchemaUtil.convert(table.schema()),
                        Lake.required(settings, "LAKE_PERSON_KEY"))),
                WatermarkStrategy.noWatermarks(), "Pulsar: tracking-events").uid("tracking-source");
        IcebergSink.forRowData(rows).table(table).tableLoader(tables).uidSuffix("tracking").append();
        Lineage.report(settings, "TrackingToLakeJob", Lake.required(settings, "PULSAR_URL"), topic(settings), "tracking_events");
        env.execute("TrackingToLakeJob-" + name);
    }

    /** The backend publishes into its environment's namespace, `tropis/prod` for example. */
    static String topic(Map<String, String> settings) {
        return "persistent://" + Lake.required(settings, "PULSAR_NAMESPACE") + "/tracking-events";
    }

    private static PulsarSource<RowData> source(Map<String, String> settings, String name, TrackingRows rows) {
        PulsarSourceBuilder<RowData> source = PulsarSource.<RowData>builder()
                .setServiceUrl(Lake.required(settings, "PULSAR_URL"))
                .setAdminUrl(Lake.required(settings, "PULSAR_ADMIN_URL"))
                .setTopics(topic(settings))
                // Used only when the subscription is created.
                .setStartCursor(StartCursor.earliest())
                .setDeserializationSchema(rows)
                .setSubscriptionName("flink-tracking-lake-" + name);
        String token = settings.getOrDefault(JobConfig.PULSAR_TOKEN_ENV, "");
        if (!token.isEmpty()) source.setAuthentication(AuthenticationToken.class.getName(), "token:" + token);
        return source.build();
    }
}
