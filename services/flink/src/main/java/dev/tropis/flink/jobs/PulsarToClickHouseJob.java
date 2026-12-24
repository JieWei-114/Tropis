package dev.tropis.flink.jobs;

import dev.tropis.flink.deserializers.AppEventDeserializer;
import dev.tropis.flink.functions.AppEventFilter;
import dev.tropis.flink.models.AppEvent;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.connector.jdbc.JdbcConnectionOptions;
import org.apache.flink.connector.jdbc.JdbcExecutionOptions;
import org.apache.flink.connector.jdbc.core.datastream.sink.JdbcSink;
import org.apache.flink.connector.pulsar.source.PulsarSource;
import org.apache.flink.connector.pulsar.source.PulsarSourceBuilder;
import org.apache.flink.connector.pulsar.source.enumerator.cursor.StartCursor;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.pulsar.client.impl.auth.AuthenticationToken;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Flink job: Pulsar analytics topic -> ClickHouse `logs.analytics_events_v2`.
 *
 * Delivery is at-least-once (checkpoints every 10 s): a restart replays the
 * rows since the last checkpoint. The table deduplicates by event_id
 * (ReplacingMergeTree, read with FINAL; the backend's analytics migrations),
 * so a replay never changes a count. In steady state one engine writes the
 * table: run this job with the backend's STREAM_ENGINE=flink, so the Node
 * AnalyticsProcessor does not subscribe. The dedup makes the overlap of a
 * node<->flink cutover safe (docs/architecture.md, "Stream engine handover").
 *
 * The subscription is flink-analytics-clickhouse-<env>. Its first start reads
 * from the earliest retained message, so a new deployment loses nothing that
 * was published before it; later starts resume the subscription's cursor (or
 * the checkpoint).
 *
 * The tenant comes from the envelope (`ce_tenantid`); events without one, or
 * whose body names another tenant, are dropped and counted (AppEventFilter).
 *
 * Run locally (every parameter is required; see JobConfig):
 *   mvn package -f services/flink/pom.xml
 *   CLICKHOUSE_PASSWORD= flink run services/flink/target/flink-jobs-0.0.1.jar \
 *     --env           local \
 *     --pulsar-url    pulsar://localhost:6650  \
 *     --pulsar-admin  http://localhost:8080    \
 *     --pulsar-topic  persistent://public/default/analytics-events \
 *     --ch-url        jdbc:clickhouse://localhost:8123/logs \
 *     --ch-user       default \
 *     --ch-table      analytics_events_v2
 */
public class PulsarToClickHouseJob {

    private static final Logger LOG = LoggerFactory.getLogger(PulsarToClickHouseJob.class);

    public static void main(String[] args) throws Exception {
        JobConfig config = JobConfig.from(args, System.getenv());

        StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.enableCheckpointing(10_000);

        DataStream<AppEvent> events =
                env.fromSource(source(config), WatermarkStrategy.noWatermarks(), "Pulsar: app-events");

        validEvents(events).sinkTo(clickHouseSink(config)).name("ClickHouse: " + config.chTable);

        LOG.info("event=flink.analytics.job-submitted env={} topic={} subscription={} table={}",
                config.env, config.pulsarTopic, config.subscriptionName(), config.chTable);
        env.execute("PulsarToClickHouseJob-" + config.env);
    }

    static PulsarSource<AppEvent> source(JobConfig config) {
        PulsarSourceBuilder<AppEvent> source = PulsarSource.<AppEvent>builder()
                .setServiceUrl(config.pulsarUrl)
                .setAdminUrl(config.pulsarAdmin)
                .setTopics(config.pulsarTopic)
                // Used only when the subscription is created.
                .setStartCursor(StartCursor.earliest())
                .setDeserializationSchema(new AppEventDeserializer())
                .setSubscriptionName(config.subscriptionName());
        if (!config.pulsarToken.isEmpty()) {
            source.setAuthentication(AuthenticationToken.class.getName(), "token:" + config.pulsarToken);
        }
        return source.build();
    }

    /** The events the job writes; the rest are counted and dropped. */
    static DataStream<AppEvent> validEvents(DataStream<AppEvent> events) {
        return events.filter(new AppEventFilter()).name("filter: type and envelope tenant");
    }

    private static JdbcSink<AppEvent> clickHouseSink(JobConfig config) {
        return JdbcSink.<AppEvent>builder()
                .withQueryStatement(
                        "INSERT INTO " + config.chTable + " "
                                + "(tenant_id, event_id, event_type, user_id, payload, ts) "
                                + "VALUES (?, ?, ?, ?, ?, ?)",
                        (stmt, event) -> {
                            stmt.setString(1, event.getTenantId());
                            stmt.setString(2, event.getEventId());
                            stmt.setString(3, event.getEventType());
                            stmt.setString(4, event.getUserId());
                            stmt.setString(5, event.getPayload());
                            stmt.setLong(6, event.getTimestamp());
                        })
                .withExecutionOptions(JdbcExecutionOptions.builder()
                        .withBatchSize(500)          // flush every 500 rows
                        .withBatchIntervalMs(1_000)  // or every 1 s
                        .withMaxRetries(3)
                        .build())
                .buildAtLeastOnce(new JdbcConnectionOptions.JdbcConnectionOptionsBuilder()
                        .withUrl(config.chUrl)
                        .withDriverName("com.clickhouse.jdbc.ClickHouseDriver")
                        .withUsername(config.chUser)
                        .withPassword(config.chPassword)
                        .build());
    }
}
