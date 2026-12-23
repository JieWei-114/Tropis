package dev.tropis.flink.jobs;

import dev.tropis.flink.models.AppEvent;
import org.apache.flink.runtime.testutils.MiniClusterResourceConfiguration;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.test.junit5.MiniClusterExtension;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;

import java.util.List;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Runs the job's filtering stage on a local MiniCluster. */
class PulsarToClickHouseJobTest {

    @RegisterExtension
    static final MiniClusterExtension MINI_CLUSTER = new MiniClusterExtension(
            new MiniClusterResourceConfiguration.Builder()
                    .setNumberTaskManagers(1)
                    .setNumberSlotsPerTaskManager(2)
                    .build());

    static AppEvent event(String id, String type, String envelopeTenant, String bodyTenant) {
        AppEvent e = new AppEvent();
        e.setEventId(id);
        e.setEventType(type);
        e.setEnvelopeTenant(envelopeTenant);
        e.setTenantId(bodyTenant);
        e.setTimestamp(1L);
        return e;
    }

    @Test
    void writesOnlyEventsWithATypeAndTheirEnvelopeTenant() throws Exception {
        // Arrange
        StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.setParallelism(2);
        DataStream<AppEvent> source = env.fromElements(
                event("keep-1", "page_view", "acme", null),
                event("keep-2", "login", "beta", "beta"),
                event("drop-no-type", null, "acme", null),
                event("drop-no-tenant", "page_view", null, "acme"),
                event("drop-other-tenant", "page_view", "acme", "beta"));

        // Act
        List<AppEvent> written = PulsarToClickHouseJob.validEvents(source).executeAndCollect(10);

        // Assert
        List<String> ids = written.stream().map(AppEvent::getEventId).sorted().collect(Collectors.toList());
        assertEquals(List.of("keep-1", "keep-2"), ids);
        assertEquals("acme", written.stream().filter(e -> e.getEventId().equals("keep-1"))
                .findFirst().orElseThrow().getTenantId());
    }
}
