package dev.tropis.flink.lake;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.util.JsonFormat;
import dev.tropis.contracts.events.v1.TrackingBatchReceived;
import dev.tropis.contracts.events.v1.TrackingEvent;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.connector.pulsar.source.config.SourceConfiguration;
import org.apache.flink.connector.pulsar.source.reader.deserializer.PulsarDeserializationSchema;
import org.apache.flink.metrics.Counter;
import org.apache.flink.metrics.MetricGroup;
import org.apache.flink.table.data.GenericRowData;
import org.apache.flink.table.data.RowData;
import org.apache.flink.table.data.StringData;
import org.apache.flink.table.data.TimestampData;
import org.apache.flink.table.runtime.typeutils.InternalTypeInfo;
import org.apache.flink.table.types.logical.RowType;
import org.apache.flink.util.Collector;
import org.apache.pulsar.client.api.Message;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;

/**
 * Turns a message of `tracking-events` (one browser's batch) into rows of
 * bronze.tracking_events, one per event, in the column order of
 * data/lake/bronze.sql. The user id becomes a PersonKey here, and email
 * addresses are masked, before anything is written.
 *
 * What can never be written is counted, logged and skipped, not thrown: see
 * AppEventDeserializer for why.
 */
public class TrackingRows implements PulsarDeserializationSchema<RowData> {

    private static final Logger LOG = LoggerFactory.getLogger(TrackingRows.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final JsonFormat.Parser CONTRACT = JsonFormat.parser().ignoringUnknownFields();
    private static final String TENANT_PROPERTY = "ce_tenantid";

    public static final String METRIC_GROUP = "lake";
    public static final String MALFORMED_COUNTER = "malformedMessages";
    public static final String DROPPED_COUNTER = "droppedEvents";

    private final RowType rowType;
    private final String personKey;

    private transient PersonKey person;
    private transient Counter malformed;
    private transient Counter dropped;

    public TrackingRows(RowType rowType, String personKey) {
        new PersonKey(personKey); // a bad key fails the submission, not the task
        this.rowType = rowType;
        this.personKey = personKey;
    }

    @Override
    public void open(PulsarInitializationContext context, SourceConfiguration configuration) {
        MetricGroup group = context.getMetricGroup().addGroup(METRIC_GROUP);
        malformed = group.counter(MALFORMED_COUNTER);
        dropped = group.counter(DROPPED_COUNTER);
        person = new PersonKey(personKey);
    }

    @Override
    public void deserialize(Message<byte[]> message, Collector<RowData> out) {
        String tenant = message.getProperty(TENANT_PROPERTY);
        JsonNode json;
        TrackingBatchReceived batch;
        try {
            json = MAPPER.readTree(message.getData());
            if (json == null || !json.isObject()) throw new IOException("body is not a JSON object");
            TrackingBatchReceived.Builder builder = TrackingBatchReceived.newBuilder();
            CONTRACT.merge(json.toString(), builder);
            batch = builder.build();
            if (tenant == null || tenant.isBlank()) throw new IOException("the envelope names no tenant");
        } catch (IOException e) {
            malformed.inc();
            LOG.warn("event=flink.lake.malformed-message topic={} messageId={} tenantId={} error={}: "
                            + "not a tracking batch of a tenant; skipped",
                    message.getTopicName(), message.getMessageId(), tenant, e.getClass().getSimpleName());
            return;
        }
        for (int i = 0; i < batch.getEventsCount(); i++) {
            TrackingEvent e = batch.getEvents(i);
            // The envelope's tenant is the authenticated one.
            if (e.getEventId().isBlank() || e.getEventName().isBlank() || !tenant.equals(e.getTenantId())) {
                dropped.inc();
                LOG.warn("event=flink.lake.event-dropped messageId={} eventId={} envelopeTenant={} bodyTenant={}: "
                                + "needs an id, a name and its envelope's tenant",
                        message.getMessageId(), e.getEventId(), tenant, e.getTenantId());
                continue;
            }
            // props as it came: a parsed Struct would print 1 as 1.0.
            JsonNode props = json.get("events").get(i).get("props");
            out.collect(GenericRowData.of(
                    text(tenant),
                    text(e.getEventId()),
                    text(e.getEventName()),
                    text(e.getAnonymousId()),
                    text(person.of(tenant, e.getUserId())),
                    text(e.getSessionId()),
                    text(Emails.mask(e.getPage())),
                    text(Emails.mask(e.getReferrer())),
                    text(Emails.mask(e.getUserAgent())),
                    text(Emails.mask(e.getScreen())),
                    text(props == null || props.isNull() ? "{}" : Emails.mask(props).toString()),
                    TimestampData.fromEpochMillis((long) e.getTimestamp()),
                    TimestampData.fromEpochMillis((long) e.getReceivedAt())));
        }
    }

    private static StringData text(String s) {
        return StringData.fromString(s); // null stays null
    }

    @Override
    public TypeInformation<RowData> getProducedType() {
        return InternalTypeInfo.of(rowType);
    }
}
