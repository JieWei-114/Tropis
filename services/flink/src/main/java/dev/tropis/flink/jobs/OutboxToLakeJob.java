package dev.tropis.flink.jobs;

import dev.tropis.flink.lake.Lake;
import dev.tropis.flink.lake.Lineage;
import dev.tropis.flink.lake.OutboxRows;
import org.apache.avro.generic.GenericRecord;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.java.utils.ParameterTool;
import org.apache.flink.connector.kafka.source.KafkaSource;
import org.apache.flink.connector.kafka.source.enumerator.initializer.OffsetsInitializer;
import org.apache.flink.formats.avro.registry.confluent.ConfluentRegistryAvroDeserializationSchema;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.table.data.RowData;
import org.apache.iceberg.Table;
import org.apache.iceberg.flink.FlinkSchemaUtil;
import org.apache.iceberg.flink.TableLoader;
import org.apache.iceberg.flink.sink.IcebergSink;
import org.apache.kafka.clients.consumer.OffsetResetStrategy;

import java.util.Map;
import java.util.Properties;

/**
 * Flink job: MongoDB's outbox -> Debezium -> Kafka -> Iceberg
 * `bronze.domain_events` (data/debezium is the first half).
 *
 * The lake reads the outbox itself, not the bus it feeds: the relay stops an
 * aggregate at an event it cannot publish, and history should not have that
 * gap. Delivery and duplicates are as in TrackingToLakeJob.
 */
public class OutboxToLakeJob {

    static final String TOPIC = "cdc.tropis.outbox";

    public static void main(String[] args) throws Exception {
        Map<String, String> settings = System.getenv();
        String name = JobConfig.environmentName(ParameterTool.fromArgs(args));
        StreamExecutionEnvironment env = Lake.environment(settings);

        TableLoader tables = Lake.bronze(settings, "domain_events");
        tables.open();
        Table table = tables.loadTable();

        KafkaSource<GenericRecord> source = KafkaSource.<GenericRecord>builder()
                .setBootstrapServers(Lake.required(settings, "KAFKA_BROKERS"))
                .setProperties(kafkaLogin(settings))
                .setTopics(TOPIC)
                .setGroupId("flink-outbox-lake-" + name)
                // Where the group stopped; from the start the first time.
                .setStartingOffsets(OffsetsInitializer.committedOffsets(OffsetResetStrategy.EARLIEST))
                // Registry ids in Confluent's layout, which Apicurio serves too.
                .setValueOnlyDeserializer(ConfluentRegistryAvroDeserializationSchema.forGeneric(
                        OutboxRows.CHANGE, Lake.required(settings, "SCHEMA_REGISTRY_URL") + "/apis/ccompat/v7"))
                .build();
        DataStream<RowData> rows = env
                .fromSource(source, WatermarkStrategy.noWatermarks(), "Kafka: " + TOPIC).uid("outbox-source")
                .flatMap(new OutboxRows(FlinkSchemaUtil.convert(table.schema()),
                        Lake.required(settings, "LAKE_PERSON_KEY"))).uid("outbox-rows").name("Outbox rows");
        IcebergSink.forRowData(rows).table(table).tableLoader(tables).uidSuffix("outbox").append();
        Lineage.report(settings, "OutboxToLakeJob", "kafka://" + Lake.required(settings, "KAFKA_BROKERS"), TOPIC, "domain_events");
        env.execute("OutboxToLakeJob-" + name);
    }

    /** What a listener with TLS or a login asks for; a plain one needs none of it. */
    static Properties kafkaLogin(Map<String, String> settings) {
        Properties login = new Properties();
        Map.of("KAFKA_SECURITY_PROTOCOL", "security.protocol",
                "KAFKA_SASL_MECHANISM", "sasl.mechanism",
                "KAFKA_SASL_JAAS_CONFIG", "sasl.jaas.config").forEach((variable, property) -> {
            String value = settings.getOrDefault(variable, "");
            if (!value.isBlank()) login.setProperty(property, value);
        });
        return login;
    }
}
