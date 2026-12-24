package dev.tropis.flink.lake;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.tropis.flink.TestMessages;
import dev.tropis.flink.TestMetrics;
import org.apache.flink.table.data.RowData;
import org.apache.flink.table.types.logical.RowType;
import org.apache.flink.util.Collector;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TrackingRowsTest {

    private static final String KEY = "a-key-for-tests-of-32-characters";

    private final TestMetrics metrics = new TestMetrics();
    private final List<RowData> out = new ArrayList<>();
    private final Collector<RowData> collector = new Collector<>() {
        @Override public void collect(RowData row) { out.add(row); }
        @Override public void close() {}
    };
    private final TrackingRows rows = new TrackingRows(RowType.of(), KEY);

    @BeforeEach
    void setUp() {
        rows.open(TestMessages.context(metrics), null);
    }

    /** What the backend publishes today, from the vectors every language checks. */
    @Test
    void writesARowPerEventAndNeverTheUserId() throws Exception {
        JsonNode vectors = new ObjectMapper().readTree(Files.readString(
                Path.of("../../proto/events/v1/testdata/tracking.batch.received.json")));
        int people = 0;
        for (JsonNode batch : vectors) {
            for (JsonNode event : batch.get("events")) {
                out.clear();
                String tenant = event.get("tenantId").asText();
                rows.deserialize(TestMessages.message("{\"events\":[" + event + "]}", tenant), collector);

                RowData row = out.get(0);
                assertEquals(tenant, row.getString(0).toString());
                assertEquals(event.get("eventId").asText(), row.getString(1).toString());
                assertEquals(event.get("props").toString(), row.getString(10).toString());
                assertEquals(event.get("timestamp").asLong(), row.getTimestamp(11, 6).getMillisecond());
                String user = event.path("userId").asText();
                assertEquals(user.isEmpty(), row.isNullAt(4));
                if (!user.isEmpty()) {
                    people++;
                    assertEquals(new PersonKey(KEY).of(tenant, user), row.getString(4).toString());
                    assertFalse(row.toString().contains(user));
                }
            }
        }
        assertTrue(people > 0, "no vector has a signed-in user");
    }

    @Test
    void skipsWhatIsNotABatchOfTheEnvelopesTenant() {
        String good = "{\"eventId\":\"1\",\"eventName\":\"page.view\",\"tenantId\":\"acme\"}";
        String other = "{\"eventId\":\"2\",\"eventName\":\"page.view\",\"tenantId\":\"beta\"}";
        String noId = "{\"eventName\":\"page.view\",\"tenantId\":\"acme\"}";

        rows.deserialize(TestMessages.message("not json", "acme"), collector);
        rows.deserialize(TestMessages.message("{\"events\":[" + good + "]}", null), collector);
        rows.deserialize(TestMessages.message("{\"events\":[" + other + "," + noId + "," + good + "]}", "acme"), collector);

        assertEquals(1, out.size());
        assertEquals("1", out.get(0).getString(1).toString());
        assertEquals(2, metrics.count(TrackingRows.MALFORMED_COUNTER));
        assertEquals(2, metrics.count(TrackingRows.DROPPED_COUNTER));
    }

    @Test
    void masksTheEmailsAClientPutsIntoItsEvents() {
        String event = "{\"eventId\":\"1\",\"eventName\":\"page.view\",\"tenantId\":\"acme\","
                + "\"page\":\"/reset?email=ada%40example.com&x=1\",\"referrer\":\"/npm/react@18.2.0/index.js\","
                + "\"props\":{\"note\":\"to\\nada@example.com\",\"ada@example.com\":[1,\"a.b+c@mail.example.org\"]}}";

        rows.deserialize(TestMessages.message("{\"events\":[" + event + "]}", "acme"), collector);

        RowData row = out.get(0);
        assertEquals("/reset?email=[email]&x=1", row.getString(6).toString());
        assertEquals("/npm/react@18.2.0/index.js", row.getString(7).toString(), "a version is no address");
        assertEquals("{\"note\":\"to\\n[email]\",\"[email]\":[1,\"[email]\"]}", row.getString(10).toString());
    }

    @Test
    void tellsPeopleApartByTenantAndRefusesAWeakKey() {
        PersonKey person = new PersonKey(KEY);
        assertNotEquals(person.of("ab", "c"), person.of("a", "bc"));
        assertThrows(IllegalArgumentException.class, () -> new PersonKey("short"));
        assertThrows(IllegalArgumentException.class, () -> new PersonKey(null));
    }
}
