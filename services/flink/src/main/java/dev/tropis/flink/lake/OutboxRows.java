package dev.tropis.flink.lake;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.apache.avro.Schema;
import org.apache.avro.SchemaBuilder;
import org.apache.avro.generic.GenericRecord;
import org.apache.flink.api.common.functions.OpenContext;
import org.apache.flink.api.common.functions.RichFlatMapFunction;
import org.apache.flink.api.common.typeinfo.TypeInformation;
import org.apache.flink.api.java.typeutils.ResultTypeQueryable;
import org.apache.flink.metrics.Counter;
import org.apache.flink.metrics.MetricGroup;
import org.apache.flink.table.data.GenericRowData;
import org.apache.flink.table.data.RowData;
import org.apache.flink.table.data.StringData;
import org.apache.flink.table.data.TimestampData;
import org.apache.flink.table.runtime.typeutils.InternalTypeInfo;
import org.apache.flink.table.types.logical.RowType;
import org.apache.flink.util.Collector;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.Iterator;
import java.util.Map;

/**
 * Turns a Debezium change of the outbox collection into a row of
 * bronze.domain_events.
 *
 * FIELDS is a list of what may pass, not of what may not: a field added to an
 * event stays out of the lake until someone says here what it is
 * (OutboxRowsTest fails until they do).
 *
 * What can never be written is counted, logged and skipped, not thrown: see
 * AppEventDeserializer for why.
 */
public class OutboxRows extends RichFlatMapFunction<GenericRecord, RowData> implements ResultTypeQueryable<RowData> {

    enum Rule {
        /** Written as it is. */
        KEEP,
        /** What a client filled in: written without the email addresses in it. */
        CLIENT,
        /** A user id: written as its PersonKey. */
        PERSON,
        /** A user id that is whom the row is about: the column `person`. */
        SUBJECT,
        /** Has a column of its own. */
        COLUMN,
        /** Personal, or free text that may be. Debezium takes it off already. */
        NEVER
    }

    static final Map<String, Map<String, Rule>> FIELDS = Map.of(
            "identity.user.created", Map.of(
                    "userId", Rule.SUBJECT, "tenantId", Rule.COLUMN,
                    "name", Rule.NEVER, "email", Rule.NEVER, "invitedBy", Rule.PERSON),
            "identity.user.updated", Map.of(
                    "userId", Rule.SUBJECT, "tenantId", Rule.COLUMN,
                    "name", Rule.NEVER, "email", Rule.NEVER, "age", Rule.NEVER,
                    "loginCount", Rule.KEEP, "roles", Rule.KEEP, "status", Rule.KEEP),
            "identity.user.deleted", Map.of(
                    "userId", Rule.SUBJECT, "tenantId", Rule.COLUMN, "email", Rule.NEVER),
            "identity.user.erased", Map.of(
                    "userId", Rule.SUBJECT, "tenantId", Rule.COLUMN),
            "analytics.event.recorded", Map.of(
                    "userId", Rule.SUBJECT, "tenantId", Rule.COLUMN, "eventId", Rule.KEEP,
                    "eventType", Rule.KEEP, "metadata", Rule.CLIENT, "timestamp", Rule.KEEP),
            "tenancy.tenant.suspended", Map.of("tenantId", Rule.COLUMN),
            "audit.entry.recorded", Map.of(
                    "actorUserId", Rule.SUBJECT, "action", Rule.KEEP, "caller", Rule.KEEP,
                    "resource", Rule.NEVER, // the whole URL, query included
                    "target", Rule.NEVER, // a user's id, or the hash of an email
                    "transport", Rule.KEEP, "outcome", Rule.KEEP, "error", Rule.NEVER,
                    "traceId", Rule.KEEP, "timestamp", Rule.KEEP));

    /** The part of Debezium's change that is read; Avro skips the rest. */
    public static final Schema CHANGE = SchemaBuilder.record("Envelope").namespace("cdc.tropis.outbox").fields()
            .optionalString("after").requiredString("op").endRecord();

    public static final String MALFORMED_COUNTER = "malformedChanges";
    public static final String UNLISTED_COUNTER = "unlistedEvents";

    private static final Logger LOG = LoggerFactory.getLogger(OutboxRows.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final RowType rowType;
    private final String personKey;

    private transient PersonKey person;
    private transient Counter malformed;
    private transient Counter unlisted;

    public OutboxRows(RowType rowType, String personKey) {
        new PersonKey(personKey); // a bad key fails the submission, not the task
        this.rowType = rowType;
        this.personKey = personKey;
    }

    @Override
    public void open(OpenContext context) {
        open(getRuntimeContext().getMetricGroup());
    }

    void open(MetricGroup metrics) {
        MetricGroup group = metrics.addGroup(TrackingRows.METRIC_GROUP);
        malformed = group.counter(MALFORMED_COUNTER);
        unlisted = group.counter(UNLISTED_COUNTER);
        person = new PersonKey(personKey);
    }

    @Override
    public void flatMap(GenericRecord change, Collector<RowData> out) {
        String op = String.valueOf(change.get("op"));
        if (!op.equals("c") && !op.equals("r")) return; // an insert, or a row the first snapshot found
        write(String.valueOf(change.get("after")), out);
    }

    /** `after` is the outbox row in MongoDB's extended JSON. */
    void write(String after, Collector<RowData> out) {
        JsonNode event;
        JsonNode payload;
        String id;
        String type;
        JsonNode time;
        try {
            JsonNode row = plain(MAPPER.readTree(after));
            event = row.path("event");
            payload = row.path("payload");
            id = event.path("id").asText();
            type = event.path("type").asText();
            time = event.path("time");
            if (id.isBlank() || type.isBlank() || !time.isIntegralNumber() || !payload.isObject()) {
                throw new IllegalArgumentException("needs an event id, type and time, and a payload");
            }
        } catch (Exception e) {
            malformed.inc();
            // Not the message of a parser: it quotes the row.
            LOG.warn("event=flink.lake.malformed-change error={}: not a row of the outbox; skipped",
                    e.getClass().getSimpleName());
            return;
        }
        Map<String, Rule> rules = FIELDS.get(type);
        if (rules == null) {
            unlisted.inc();
            LOG.warn("event=flink.lake.unlisted-event eventId={} type={}: OutboxRows does not say what may pass; skipped",
                    id, type);
            return;
        }

        String tenant = event.path("tenantId").asText(null);
        String scope = tenant == null ? "" : tenant;
        String subject = null;
        ObjectNode data = MAPPER.createObjectNode();
        for (Iterator<Map.Entry<String, JsonNode>> it = payload.fields(); it.hasNext(); ) {
            Map.Entry<String, JsonNode> field = it.next();
            Rule rule = rules.getOrDefault(field.getKey(), Rule.NEVER);
            if (rule == Rule.KEEP) data.set(field.getKey(), field.getValue());
            if (rule == Rule.CLIENT) data.set(field.getKey(), Emails.mask(field.getValue()));
            if (rule == Rule.PERSON) data.put(field.getKey(), person.of(scope, field.getValue().asText()));
            if (rule == Rule.SUBJECT) subject = person.of(scope, field.getValue().asText());
        }
        out.collect(GenericRowData.of(
                StringData.fromString(tenant),
                StringData.fromString(id),
                StringData.fromString(type),
                StringData.fromString(subject),
                StringData.fromString(data.toString()),
                TimestampData.fromEpochMillis(time.asLong())));
    }

    /** Extended JSON without its type wrappers: {"$numberLong": "7"} is 7. */
    private static JsonNode plain(JsonNode node) {
        if (node.isArray()) {
            ArrayNode array = MAPPER.createArrayNode();
            node.forEach(n -> array.add(plain(n)));
            return array;
        }
        // MongoDB keeps a JavaScript number as a double and prints 2E3 for 2000.
        if (node.isDouble() && node.asDouble() == Math.rint(node.asDouble()) && Math.abs(node.asDouble()) < 1L << 53) {
            return MAPPER.getNodeFactory().numberNode(node.asLong());
        }
        if (!node.isObject()) return node;
        if (node.size() == 1) {
            JsonNode number = node.has("$numberLong") ? node.get("$numberLong") : node.get("$numberInt");
            if (number != null) return MAPPER.getNodeFactory().numberNode(Long.parseLong(number.asText()));
            if (node.has("$numberDouble")) return MAPPER.getNodeFactory().numberNode(node.get("$numberDouble").asDouble());
            if (node.has("$date")) return plain(node.get("$date"));
            if (node.has("$oid")) return node.get("$oid");
        }
        ObjectNode object = MAPPER.createObjectNode();
        node.fields().forEachRemaining(f -> object.set(f.getKey(), plain(f.getValue())));
        return object;
    }

    @Override
    public TypeInformation<RowData> getProducedType() {
        return InternalTypeInfo.of(rowType);
    }
}
