package dev.tropis.flink.deserializers;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.util.JsonFormat;
import dev.tropis.contracts.events.v1.AnalyticsEventRecorded;
import dev.tropis.flink.models.AppEvent;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.connector.pulsar.source.config.SourceConfiguration;
import org.apache.flink.connector.pulsar.source.reader.deserializer.PulsarDeserializationSchema;
import org.apache.flink.metrics.Counter;
import org.apache.flink.metrics.MetricGroup;
import org.apache.flink.util.Collector;
import org.apache.pulsar.client.api.Message;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;

/**
 * Deserializes the JSON body into an AppEvent and attaches the envelope
 * tenant from the `ce_tenantid` message property.
 *
 * The body is the protojson of {@code tropis.events.v1.AnalyticsEventRecorded}
 * (proto/events/v1/analytics.proto), the contract the backend publishes and
 * checks against; the class is generated from that file at build time, so a
 * field the backend adds is not a hand copy to keep in step here. Fields this
 * job does not know yet are ignored. `metadata` is taken from the JSON as it
 * came, not from the parsed Struct, so ClickHouse stores the client's JSON
 * text (a Struct would print every number as a double: 1 becomes 1.0).
 *
 * A message that can never be written is dropped here, counted and logged,
 * not thrown: an exception fails the job, which restores from the checkpoint
 * and reads the same message again, so one bad body would crash-loop the job
 * forever. Two cases: a body that is not an event object (`malformedMessages`)
 * and an event without an eventId, which the table deduplicates on
 * (`eventsWithoutId`). The Node consumer drops both the same way.
 */
public class AppEventDeserializer implements PulsarDeserializationSchema<AppEvent> {

    private static final Logger LOG = LoggerFactory.getLogger(AppEventDeserializer.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final JsonFormat.Parser CONTRACT = JsonFormat.parser().ignoringUnknownFields();
    private static final String TENANT_PROPERTY = "ce_tenantid";

    /** Metric group the drop counters live in: <operator>.analytics.<name>. */
    public static final String METRIC_GROUP = "analytics";
    public static final String MALFORMED_COUNTER = "malformedMessages";
    public static final String NO_ID_COUNTER = "eventsWithoutId";

    private transient Counter malformed;
    private transient Counter withoutId;

    @Override
    public void open(PulsarInitializationContext context, SourceConfiguration configuration) {
        MetricGroup group = context.getMetricGroup().addGroup(METRIC_GROUP);
        malformed = group.counter(MALFORMED_COUNTER);
        withoutId = group.counter(NO_ID_COUNTER);
    }

    @Override
    public void deserialize(Message<byte[]> message, Collector<AppEvent> out) {
        JsonNode json;
        AnalyticsEventRecorded body;
        try {
            json = MAPPER.readTree(message.getData());
            if (json == null || !json.isObject()) {
                throw new IOException("body is not a JSON object");
            }
            AnalyticsEventRecorded.Builder builder = AnalyticsEventRecorded.newBuilder();
            CONTRACT.merge(json.toString(), builder);
            body = builder.build();
        } catch (IOException e) {
            malformed.inc();
            LOG.warn("event=flink.analytics.malformed-message topic={} messageId={} tenantId={} error={}: "
                            + "body is not an analytics event; skipped",
                    message.getTopicName(), message.getMessageId(), message.getProperty(TENANT_PROPERTY),
                    e.getClass().getSimpleName());
            return;
        }
        if (body.getEventId().isBlank()) {
            withoutId.inc();
            LOG.warn("event=flink.analytics.event-id-missing topic={} messageId={} tenantId={}: "
                            + "event carries no eventId; skipped",
                    message.getTopicName(), message.getMessageId(), message.getProperty(TENANT_PROPERTY));
            return;
        }

        AppEvent event = new AppEvent();
        event.setEventId(body.getEventId());
        // Absent strings stay null, as they were before the contract (proto3
        // reads them as ""): the filter and the drop logs see what they did.
        event.setEventType(nullIfEmpty(body.getEventType()));
        event.setUserId(body.hasUserId() ? body.getUserId() : null);
        event.setTenantId(nullIfEmpty(body.getTenantId()));
        // JsonNode.toString() writes valid JSON and cannot fail.
        JsonNode metadata = json.get("metadata");
        event.setPayload(metadata == null || metadata.isNull() ? "{}" : metadata.toString());
        // Epoch milliseconds, a JSON number on the wire (a double in the
        // contract, exact below 2^53).
        event.setTimestamp((long) body.getTimestamp());
        event.setEnvelopeTenant(message.getProperty(TENANT_PROPERTY));
        out.collect(event);
    }

    private static String nullIfEmpty(String s) {
        return s.isEmpty() ? null : s;
    }

    @Override
    public TypeInformation<AppEvent> getProducedType() {
        return TypeInformation.of(AppEvent.class);
    }
}
