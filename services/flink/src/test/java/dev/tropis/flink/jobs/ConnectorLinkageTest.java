package dev.tropis.flink.jobs;

import org.apache.pulsar.client.impl.PulsarClientImpl;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

/**
 * pom.xml raises the Pulsar client above what the connector was compiled with.
 * Nothing else here starts the source, so a client without a method the
 * connector calls would compile, pass, and end the job at its start with
 * NoSuchMethodError, as 3.0.17 did.
 */
class ConnectorLinkageTest {

    @Test
    void theClientHasWhatTheConnectorCalls() {
        assertDoesNotThrow(() -> PulsarClientImpl.class.getMethod("getPartitionedTopicMetadata", String.class));
    }
}
