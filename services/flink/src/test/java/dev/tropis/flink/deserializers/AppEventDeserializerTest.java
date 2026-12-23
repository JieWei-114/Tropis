package dev.tropis.flink.deserializers;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.tropis.flink.TestMetrics;
import dev.tropis.flink.models.AppEvent;
import org.apache.flink.connector.pulsar.source.reader.deserializer.PulsarDeserializationSchema.PulsarInitializationContext;
import org.apache.flink.util.Collector;
import org.apache.pulsar.client.api.Message;
import org.apache.pulsar.client.api.MessageId;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AppEventDeserializerTest {

    private TestMetrics metrics;
    private AppEventDeserializer deserializer;
    private final List<AppEvent> out = new ArrayList<>();
    private final Collector<AppEvent> collector = new Collector<>() {
        @Override public void collect(AppEvent record) { out.add(record); }
        @Override public void close() {}
    };

    @BeforeEach
    void setUp() {
        metrics = new TestMetrics();
        deserializer = new AppEventDeserializer();
        deserializer.open(context(metrics), null);
    }

    /**
     * The golden vectors every language checks (proto/events/v1/testdata): what
     * the backend publishes today parses through the generated contract into
     * the row the job writes, metadata kept as the JSON it came as.
     */
    @Test
    void parsesEveryGoldenVectorOfTheContract() throws IOException {
        ObjectMapper mapper = new ObjectMapper();
        JsonNode vectors = mapper.readTree(Files.readString(
                Path.of("../../proto/events/v1/testdata/analytics.event.recorded.json")));
        assertTrue(vectors.size() > 0);

        for (JsonNode v : vectors) {
            out.clear();
            deserializer.deserialize(message(v.toString(), v.get("tenantId").asText()), collector);

            assertEquals(1, out.size(), v.toString());
            AppEvent e = out.get(0);
            assertEquals(v.get("eventId").asText(), e.getEventId());
            assertEquals(v.get("eventType").asText(), e.getEventType());
            assertEquals(v.has("userId") ? v.get("userId").asText() : "", e.getUserId());
            assertEquals(v.get("metadata").toString(), e.getPayload());
            assertEquals(v.get("timestamp").asLong(), e.getTimestamp());
        }
        assertEquals(0, metrics.count(AppEventDeserializer.MALFORMED_COUNTER));
    }

    /** A field of the wrong type breaks the contract: counted and skipped, never thrown. */
    @Test
    void skipsABodyThatBreaksTheContract() {
        Message<byte[]> msg = message("{\"eventId\":\"e1\",\"timestamp\":\"yesterday\"}", "acme");

        assertDoesNotThrow(() -> deserializer.deserialize(msg, collector));

        assertTrue(out.isEmpty());
        assertEquals(1, metrics.count(AppEventDeserializer.MALFORMED_COUNTER));
    }

    @Test
    void parsesAnEventAndTakesTheTenantFromTheEnvelope() {
        // Arrange
        Message<byte[]> msg = message(
                "{\"eventId\":\"e1\",\"eventType\":\"page_view\",\"userId\":\"u1\","
                        + "\"metadata\":{\"path\":\"/x\"},\"timestamp\":1712345678000,\"extra\":1}",
                "acme");

        // Act
        deserializer.deserialize(msg, collector);

        // Assert
        assertEquals(1, out.size());
        AppEvent e = out.get(0);
        assertEquals("e1", e.getEventId());
        assertEquals("page_view", e.getEventType());
        assertEquals("acme", e.getTenantId());
        assertEquals("{\"path\":\"/x\"}", e.getPayload());
        assertEquals(1712345678000L, e.getTimestamp());
    }

    @Test
    void skipsAndCountsAMalformedBodyInsteadOfThrowing() {
        // Regression: readValue threw, the job restarted from its checkpoint
        // and read the same message again — a crash loop on one bad body.
        Message<byte[]> msg = message("not json {", "acme");

        assertDoesNotThrow(() -> deserializer.deserialize(msg, collector));

        assertTrue(out.isEmpty());
        assertEquals(1, metrics.count(AppEventDeserializer.MALFORMED_COUNTER));
    }

    @Test
    void skipsAndCountsABodyThatIsNotAnObject() {
        deserializer.deserialize(message("[1,2]", "acme"), collector);

        assertTrue(out.isEmpty());
        assertEquals(1, metrics.count(AppEventDeserializer.MALFORMED_COUNTER));
    }

    @Test
    void skipsAndCountsAnEventWithoutId() {
        // The table deduplicates on event_id; a row without one could never
        // be deduplicated, and the JDBC insert of a null id fails the job.
        deserializer.deserialize(message("{\"eventType\":\"page_view\"}", "acme"), collector);
        deserializer.deserialize(message("{\"eventId\":\" \",\"eventType\":\"page_view\"}", "acme"), collector);

        assertTrue(out.isEmpty());
        assertEquals(2, metrics.count(AppEventDeserializer.NO_ID_COUNTER));
        assertEquals(0, metrics.count(AppEventDeserializer.MALFORMED_COUNTER));
    }

    @Test
    void writesAnEmptyObjectWhenMetadataIsMissingOrNull() {
        deserializer.deserialize(message("{\"eventId\":\"e1\",\"eventType\":\"t\"}", "acme"), collector);
        deserializer.deserialize(message("{\"eventId\":\"e2\",\"eventType\":\"t\",\"metadata\":null}", "acme"), collector);

        assertEquals("{}", out.get(0).getPayload());
        assertEquals("{}", out.get(1).getPayload());
    }

    @Test
    void leavesTheTenantUnsetWhenTheBodyNamesAnotherTenant() {
        deserializer.deserialize(
                message("{\"eventId\":\"e1\",\"eventType\":\"t\",\"tenantId\":\"other\"}", "acme"), collector);

        assertNull(out.get(0).getTenantId());
    }

    @SuppressWarnings("unchecked")
    static Message<byte[]> message(String body, String tenant) {
        byte[] data = body.getBytes(StandardCharsets.UTF_8);
        Map<String, String> props = tenant == null ? Map.of() : Map.of("ce_tenantid", tenant);
        return (Message<byte[]>) Proxy.newProxyInstance(
                Message.class.getClassLoader(), new Class<?>[] {Message.class},
                (proxy, method, args) -> {
                    switch (method.getName()) {
                        case "getData": return data;
                        case "getValue": return data;
                        case "getTopicName": return "persistent://public/default/analytics-events";
                        case "getMessageId": return MessageId.earliest;
                        case "getProperty": return props.get((String) args[0]);
                        case "toString": return "Message(test)";
                        default: throw new UnsupportedOperationException(method.getName());
                    }
                });
    }

    static PulsarInitializationContext context(TestMetrics metrics) {
        return (PulsarInitializationContext) Proxy.newProxyInstance(
                PulsarInitializationContext.class.getClassLoader(),
                new Class<?>[] {PulsarInitializationContext.class},
                (proxy, method, args) -> {
                    if ("getMetricGroup".equals(method.getName())) return metrics;
                    throw new UnsupportedOperationException(method.getName());
                });
    }
}
