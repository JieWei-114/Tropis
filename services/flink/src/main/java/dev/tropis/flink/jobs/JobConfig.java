package dev.tropis.flink.jobs;

import org.apache.flink.api.java.utils.ParameterTool;

import java.util.Map;
import java.util.regex.Pattern;

/**
 * Settings of PulsarToClickHouseJob. Every one is required and there are no
 * defaults: a job that silently falls back to localhost reads or writes the
 * wrong place, so a missing value fails the submission and names the key.
 */
public final class JobConfig {

    /** Environment variable holding the ClickHouse password (may be empty, must be set). */
    public static final String CH_PASSWORD_ENV = "CLICKHOUSE_PASSWORD";

    /** Environment variable holding the token the broker asks for (unset or empty: it asks for none). */
    public static final String PULSAR_TOKEN_ENV = "PULSAR_TOKEN";

    private static final Pattern ENV = Pattern.compile("[a-z][a-z0-9-]{0,31}");
    private static final Pattern IDENTIFIER = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*");
    // ParameterTool's value for a flag given without one (`--env --x y`).
    private static final String NO_VALUE = "__NO_VALUE_KEY";

    public final String pulsarUrl;
    public final String pulsarAdmin;
    public final String pulsarTopic;
    public final String pulsarToken;
    public final String env;
    public final String chUrl;
    public final String chUser;
    public final String chPassword;
    public final String chTable;

    private JobConfig(ParameterTool p, Map<String, String> environment) {
        pulsarUrl = required(p, "pulsar-url", "Pulsar service URL, e.g. pulsar://pulsar:6650");
        pulsarAdmin = required(p, "pulsar-admin", "Pulsar admin URL, e.g. http://pulsar:8080");
        pulsarTopic = required(p, "pulsar-topic", "analytics topic, e.g. persistent://public/default/analytics-events");
        env = environmentName(p);
        chUrl = required(p, "ch-url",
                "ClickHouse JDBC URL, e.g. jdbc:clickhouse://clickhouse:8123/logs (TLS: jdbc:clickhouse:https://…?ssl=true)");
        chUser = required(p, "ch-user", "ClickHouse user");
        chTable = required(p, "ch-table", "destination table, e.g. analytics_events_v2");
        if (!IDENTIFIER.matcher(chTable).matches()) {
            throw new IllegalArgumentException("Invalid --ch-table " + chTable + ": expected an identifier");
        }
        // From the environment, never an argument: program arguments are shown
        // in the Flink web UI and REST API.
        String password = environment.get(CH_PASSWORD_ENV);
        if (password == null) {
            throw new IllegalArgumentException("Missing environment variable " + CH_PASSWORD_ENV
                    + " (ClickHouse password; set it empty for a user without one)");
        }
        chPassword = password;
        pulsarToken = environment.getOrDefault(PULSAR_TOKEN_ENV, "");
    }

    public static JobConfig from(String[] args, Map<String, String> environment) {
        return new JobConfig(ParameterTool.fromArgs(args), environment);
    }

    /**
     * The Pulsar subscription. The environment is part of it, so two
     * environments sharing a cluster never split one subscription's messages,
     * and a new job and an old writer on different subscriptions can overlap
     * during a cutover (docs/architecture.md, "Stream engine handover").
     */
    public String subscriptionName() {
        return "flink-analytics-clickhouse-" + env;
    }

    /** --env, which every job takes. */
    static String environmentName(ParameterTool p) {
        String env = required(p, "env", "deployment environment, e.g. staging; part of the subscription name");
        if (!ENV.matcher(env).matches()) {
            throw new IllegalArgumentException("Invalid --env " + env + ": expected [a-z][a-z0-9-]{0,31}");
        }
        return env;
    }

    private static String required(ParameterTool p, String key, String what) {
        String v = p.get(key);
        if (v == null || v.isBlank() || NO_VALUE.equals(v)) {
            throw new IllegalArgumentException("Missing required parameter --" + key + " (" + what + ")");
        }
        return v;
    }
}
