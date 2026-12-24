package dev.tropis.flink.lake;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Tells the lineage collector (OPENLINEAGE_URL) which topic fills which table,
 * once, when a job is submitted: a streaming job reads and writes the same
 * ones for as long as it runs.
 *
 * Not OpenLineage's own Flink listener: it names an Iceberg table by its place
 * in S3, where dbt names it by its place in Trino, and the graph would break
 * in two at bronze.
 */
public final class Lineage {

    private static final Logger LOG = LoggerFactory.getLogger(Lineage.class);
    private static final Duration LIMIT = Duration.ofSeconds(2);

    private Lineage() {}

    /** Never throws: a job runs as well without its lineage. */
    public static void report(Map<String, String> settings, String job, String source, String topic, String table) {
        String url = settings.getOrDefault("OPENLINEAGE_URL", "");
        if (url.isEmpty()) return;
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(url + "/api/v1/lineage")).timeout(LIMIT)
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(event(settings, job, source, topic, table))).build();
            int status = HttpClient.newBuilder().connectTimeout(LIMIT).build()
                    .send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
            if (status >= 300) LOG.warn("event=flink.lake.lineage-refused job={} status={}", job, status);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            LOG.warn("event=flink.lake.lineage-failed job={} error={}", job, e.toString());
        }
    }

    static String event(Map<String, String> settings, String job, String source, String topic, String table)
            throws Exception {
        String trino = settings.getOrDefault("LINEAGE_TABLE_NAMESPACE", "trino://trino:8080");
        return new ObjectMapper().writeValueAsString(Map.of(
                "eventType", "COMPLETE",
                "eventTime", Instant.now().toString(),
                "producer", "https://github.com/JieWei-114/Tropis/tree/master/services/flink",
                "schemaURL", "https://openlineage.io/spec/2-0-2/OpenLineage.json#/$defs/RunEvent",
                "run", Map.of("runId", UUID.randomUUID().toString()),
                "job", Map.of("namespace", "flink", "name", job),
                "inputs", List.of(Map.of("namespace", source, "name", topic)),
                "outputs", List.of(Map.of("namespace", trino, "name", "lake.bronze." + table))));
    }
}
