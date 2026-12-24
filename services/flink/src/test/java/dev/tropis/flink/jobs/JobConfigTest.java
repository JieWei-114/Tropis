package dev.tropis.flink.jobs;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JobConfigTest {

    private static final Map<String, String> ENV = Map.of(JobConfig.CH_PASSWORD_ENV, "");

    static List<String> args() {
        return new ArrayList<>(List.of(
                "--pulsar-url", "pulsar://pulsar:6650",
                "--pulsar-admin", "http://pulsar:8080",
                "--pulsar-topic", "persistent://public/default/analytics-events",
                "--env", "staging",
                "--ch-url", "jdbc:clickhouse://clickhouse:8123/logs",
                "--ch-user", "writer",
                "--ch-table", "analytics_events_v2"));
    }

    static List<String> without(String key) {
        List<String> a = args();
        int i = a.indexOf("--" + key);
        a.remove(i + 1);
        a.remove(i);
        return a;
    }

    @Test
    void readsEverySetting() {
        JobConfig c = JobConfig.from(args().toArray(new String[0]), Map.of(JobConfig.CH_PASSWORD_ENV, "pw"));

        assertEquals("pulsar://pulsar:6650", c.pulsarUrl);
        assertEquals("writer", c.chUser);
        assertEquals("pw", c.chPassword);
        assertEquals("analytics_events_v2", c.chTable);
    }

    @Test
    void putsTheEnvironmentInTheSubscriptionName() {
        JobConfig c = JobConfig.from(args().toArray(new String[0]), ENV);

        assertEquals("flink-analytics-clickhouse-staging", c.subscriptionName());
    }

    @ParameterizedTest
    @ValueSource(strings = {"pulsar-url", "pulsar-admin", "pulsar-topic", "env", "ch-url", "ch-user", "ch-table"})
    void failsNamingAMissingParameter(String key) {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> JobConfig.from(without(key).toArray(new String[0]), ENV));

        assertTrue(e.getMessage().contains("--" + key), e.getMessage());
    }

    @Test
    void treatsAFlagWithoutValueAsMissing() {
        List<String> a = without("env");
        a.add(0, "--env");

        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> JobConfig.from(a.toArray(new String[0]), ENV));

        assertTrue(e.getMessage().contains("--env"), e.getMessage());
    }

    @Test
    void requiresThePasswordVariableToBeSet() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> JobConfig.from(args().toArray(new String[0]), Map.of()));

        assertTrue(e.getMessage().contains(JobConfig.CH_PASSWORD_ENV), e.getMessage());
    }

    @Test
    void signsInToTheBrokerOnlyWithATokenGiven() {
        String[] a = args().toArray(new String[0]);

        assertEquals("", JobConfig.from(a, ENV).pulsarToken);
        assertEquals("t", JobConfig.from(a, Map.of(JobConfig.CH_PASSWORD_ENV, "", JobConfig.PULSAR_TOKEN_ENV, "t")).pulsarToken);
    }

    @ParameterizedTest
    @ValueSource(strings = {"Prod", "has space", "-x"})
    void rejectsAnInvalidEnvironment(String env) {
        List<String> a = without("env");
        a.add("--env");
        a.add(env);

        assertThrows(IllegalArgumentException.class, () -> JobConfig.from(a.toArray(new String[0]), ENV));
    }

    @Test
    void rejectsATableThatIsNotAnIdentifier() {
        List<String> a = without("ch-table");
        a.add("--ch-table");
        a.add("t; DROP TABLE x");

        assertThrows(IllegalArgumentException.class, () -> JobConfig.from(a.toArray(new String[0]), ENV));
    }
}
