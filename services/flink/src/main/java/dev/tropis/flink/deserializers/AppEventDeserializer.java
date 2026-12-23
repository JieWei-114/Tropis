package dev.tropis.flink.deserializers;

import dev.tropis.flink.models.AppEvent;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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
    private static final String TENANT_PROPERTY = "ce_tenantid";

    /** Metric group the drop counters live in: <operator>.analytics.<name>. */
    public static final String METRIC_GROUP = "analytics";
    public static final String MALFORMED_COUNTER = "malformedMessages";
    public static final String NO_ID_COUNTER = "eventsWithoutId";

    private transient Counter malformed;
    private transient Counter withoutId;

    /** The wire shape of the body; unknown fields are ignored. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    static final class Body {
        public String eventId;
        public String eventType;
        public String userId;
        public String tenantId;
        public JsonNode metadata;
        public long timestamp;
    }

    @Override
    public void open(PulsarInitializationContext context, SourceConfiguration configuration) {
        MetricGroup group = context.getMetricGroup().addGroup(METRIC_GROUP);
        malformed = group.counter(MALFORMED_COUNTER);
        withoutId = group.counter(NO_ID_COUNTER);
    }

    @Override
    public void deserialize(Message<byte[]> message, Collector<AppEvent> out) {
        Body body;
        try {
            body = MAPPER.readValue(message.getData(), Body.class);
        } catch (IOException e) {
            malformed.inc();
            LOG.warn("event=flink.analytics.malformed-message topic={} messageId={} tenantId={} error={}: "
                            + "body is not an analytics event; skipped",
                    message.getTopicName(), message.getMessageId(), message.getProperty(TENANT_PROPERTY),
                    e.getClass().getSimpleName());
            return;
        }
        if (body == null || body.eventId == null || body.eventId.isBlank()) {
            withoutId.inc();
            LOG.warn("event=flink.analytics.event-id-missing topic={} messageId={} tenantId={}: "
                            + "event carries no eventId; skipped",
                    message.getTopicName(), message.getMessageId(), message.getProperty(TENANT_PROPERTY));
            return;
        }

        AppEvent event = new AppEvent();
        event.setEventId(body.eventId);
        event.setEventType(body.eventType);
        event.setUserId(body.userId);
        event.setTenantId(body.tenantId);
        // JsonNode.toString() writes valid JSON and cannot fail.
        event.setPayload(body.metadata == null || body.metadata.isNull() ? "{}" : body.metadata.toString());
        event.setTimestamp(body.timestamp);
        event.setEnvelopeTenant(message.getProperty(TENANT_PROPERTY));
        out.collect(event);
    }

    @Override
    public TypeInformation<AppEvent> getProducedType() {
        return TypeInformation.of(AppEvent.class);
    }
}
