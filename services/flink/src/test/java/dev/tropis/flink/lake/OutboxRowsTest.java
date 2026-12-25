package dev.tropis.flink.lake;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.Descriptors.Descriptor;
import com.google.protobuf.Descriptors.FieldDescriptor;
import com.google.protobuf.Descriptors.FileDescriptor;
import dev.tropis.contracts.events.v1.AnalyticsEventRecorded;
import dev.tropis.contracts.events.v1.AuditEntryRecorded;
import dev.tropis.contracts.events.v1.Options;
import dev.tropis.contracts.events.v1.TenantSuspended;
import dev.tropis.contracts.events.v1.UserCreated;
import dev.tropis.flink.TestMetrics;
import dev.tropis.flink.lake.OutboxRows.Rule;
import org.apache.flink.table.data.RowData;
import org.apache.flink.table.types.logical.RowType;
import org.apache.flink.util.Collector;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class OutboxRowsTest {

    private static final String KEY = "a-key-for-tests-of-32-characters";

    private final TestMetrics metrics = new TestMetrics();
    private final List<RowData> out = new ArrayList<>();
    private final Collector<RowData> collector = new Collector<>() {
        @Override public void collect(RowData row) { out.add(row); }
        @Override public void close() {}
    };
    private final OutboxRows rows = new OutboxRows(RowType.of(), KEY);

    @BeforeEach
    void setUp() {
        rows.open(metrics);
    }

    /** A field added to an event must be given a rule before it can merge. */
    @Test
    void saysOfEveryFieldOfEveryOutboxEventWhetherItMayPass() {
        for (FileDescriptor file : List.of(UserCreated.getDescriptor().getFile(),
                AnalyticsEventRecorded.getDescriptor().getFile(), AuditEntryRecorded.getDescriptor().getFile(),
                TenantSuspended.getDescriptor().getFile())) {
            for (Descriptor event : file.getMessageTypes()) {
                if (!event.getOptions().hasExtension(Options.event)) continue;
                String type = event.getOptions().getExtension(Options.event).getType();
                Set<String> fields = event.getFields().stream()
                        .map(FieldDescriptor::getJsonName).collect(Collectors.toCollection(TreeSet::new));
                assertTrue(OutboxRows.FIELDS.containsKey(type), type + " has no rules");
                assertEquals(fields, new TreeSet<>(OutboxRows.FIELDS.get(type).keySet()), type);
            }
        }
    }

    /** dbt refuses an event type it was not told of, and builds nothing after it. */
    @Test
    void dbtKnowsEveryEventThatMayPass() throws Exception {
        String silver = Files.readString(Path.of("../../data/dbt/models/silver/silver.yml"));
        Set<String> known = silver.lines().map(String::strip)
                .filter(line -> line.matches("- [a-z]+\\.[a-z]+\\.[a-z]+"))
                .map(line -> line.substring(2)).collect(Collectors.toCollection(TreeSet::new));
        assertEquals(new TreeSet<>(OutboxRows.FIELDS.keySet()), known);
    }

    @Test
    void debeziumTakesOffEveryFieldThatMustNeverPass() throws Exception {
        Set<String> excluded = Set.of(new ObjectMapper().readTree(Files.readString(
                Path.of("../../data/debezium/outbox.json"))).get("field.exclude.list").asText().split(","));
        OutboxRows.FIELDS.forEach((type, rules) -> rules.forEach((field, rule) -> {
            if (rule == Rule.NEVER) assertTrue(excluded.contains("tropis.outbox.payload." + field), type + "." + field);
        }));
    }

    @Test
    void writesAPersonAsTheirKeyAndDropsWhatIsPersonal() {
        rows.write(row("identity.user.created", "\"userId\":\"u-1\",\"tenantId\":\"acme\",\"name\":\"Ada\","
                + "\"email\":\"ada@example.com\",\"invitedBy\":\"u-2\",\"notDeclared\":\"x\""), collector);

        RowData row = out.get(0);
        PersonKey person = new PersonKey(KEY);
        assertEquals("acme", row.getString(0).toString());
        assertEquals("ev-1", row.getString(1).toString());
        assertEquals("identity.user.created", row.getString(2).toString());
        assertEquals(person.of("acme", "u-1"), row.getString(3).toString());
        assertEquals("{\"invitedBy\":\"" + person.of("acme", "u-2") + "\"}", row.getString(4).toString());
        assertEquals(1798113546235L, row.getTimestamp(5, 6).getMillisecond());
        for (String secret : List.of("u-1", "u-2", "Ada", "ada@", "notDeclared")) {
            assertFalse(row.toString().contains(secret), secret);
        }
    }

    @Test
    void readsMongosExtendedJson() {
        rows.write(row("analytics.event.recorded", "\"eventId\":\"a\",\"timestamp\":1.798113546235E12,"
                + "\"metadata\":{\"n\":1.5,\"big\":{\"$numberLong\":\"7\"},\"list\":[{\"$numberInt\":\"3\"}]}"), collector);

        assertEquals("{\"eventId\":\"a\",\"timestamp\":1798113546235,\"metadata\":{\"n\":1.5,\"big\":7,\"list\":[3]}}",
                out.get(0).getString(4).toString());
        assertTrue(out.get(0).isNullAt(3), "nobody was signed in");
    }

    @Test
    void masksTheEmailsInWhatAClientFilledIn() {
        rows.write(row("analytics.event.recorded", "\"eventId\":\"a\",\"metadata\":{\"to\":\"ada@example.com\",\"n\":1}"),
                collector);

        assertEquals("{\"eventId\":\"a\",\"metadata\":{\"to\":\"[email]\",\"n\":1}}", out.get(0).getString(4).toString());
    }

    @Test
    void countsAndSkipsWhatItCannotWrite() {
        rows.write("not json", collector);
        rows.write("null", collector);
        rows.write("{\"payload\":{},\"event\":{\"id\":\"e\",\"type\":\"t\"}}", collector);
        rows.write(row("billing.invoice.paid", "\"card\":\"4111\""), collector);

        assertEquals(List.of(), out);
        assertEquals(3, metrics.count(OutboxRows.MALFORMED_COUNTER));
        assertEquals(1, metrics.count(OutboxRows.UNLISTED_COUNTER));
    }

    private static String row(String type, String payload) {
        return "{\"_id\":{\"$oid\":\"6b2d090a0357a5cd77390ff1\"},\"payload\":{" + payload + "},\"event\":{\"id\":\"ev-1\","
                + "\"type\":\"" + type + "\",\"tenantId\":\"acme\",\"time\":{\"$date\":1798113546235}}}";
    }
}
