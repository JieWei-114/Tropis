package dev.tropis.flink.jobs;

import org.junit.jupiter.api.Test;

import java.util.Map;
import java.util.Properties;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LakeJobsTest {

    @Test
    void readsTrackingFromTheNamespaceTheBackendPublishesInto() {
        assertEquals("persistent://tropis/prod/tracking-events",
                TrackingToLakeJob.topic(Map.of("PULSAR_NAMESPACE", "tropis/prod")));

        IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> TrackingToLakeJob.topic(Map.of()));
        assertTrue(e.getMessage().contains("PULSAR_NAMESPACE"), e.getMessage());
    }

    @Test
    void signsInToKafkaWhenItIsToldHow() {
        Properties login = OutboxToLakeJob.kafkaLogin(Map.of("KAFKA_SECURITY_PROTOCOL", "SASL_SSL",
                "KAFKA_SASL_MECHANISM", "SCRAM-SHA-512", "KAFKA_SASL_JAAS_CONFIG", "module required;"));

        assertEquals(Map.of("security.protocol", "SASL_SSL", "sasl.mechanism", "SCRAM-SHA-512",
                "sasl.jaas.config", "module required;"), login);
        assertEquals(Map.of(), OutboxToLakeJob.kafkaLogin(Map.of("KAFKA_SASL_JAAS_CONFIG", "")));
    }
}
