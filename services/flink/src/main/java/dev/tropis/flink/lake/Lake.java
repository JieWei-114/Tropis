package dev.tropis.flink.lake;

import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.hadoop.conf.Configuration;
import org.apache.iceberg.catalog.Namespace;
import org.apache.iceberg.catalog.TableIdentifier;
import org.apache.iceberg.flink.CatalogLoader;
import org.apache.iceberg.flink.TableLoader;

import java.util.HashMap;
import java.util.Map;

/**
 * What the jobs that write to the lake share. Their settings come from the
 * environment, not from arguments: the Flink UI shows arguments.
 */
public final class Lake {

    private static final long CHECKPOINT_MS = 60_000;

    private Lake() {}

    /**
     * Rows show up in a table with each checkpoint: the interval is how late
     * they are, and each one leaves at least one small file to compact.
     */
    public static StreamExecutionEnvironment environment(Map<String, String> settings) {
        StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.enableCheckpointing(
                Long.parseLong(settings.getOrDefault("LAKE_CHECKPOINT_MS", String.valueOf(CHECKPOINT_MS))));
        return env;
    }

    public static TableLoader bronze(Map<String, String> settings, String table) {
        return TableLoader.fromCatalog(catalog(settings), TableIdentifier.of(Namespace.of("bronze"), table));
    }

    static CatalogLoader catalog(Map<String, String> settings) {
        Map<String, String> p = new HashMap<>();
        p.put("uri", required(settings, "POLARIS_URL") + "/api/catalog");
        p.put("oauth2-server-uri", required(settings, "POLARIS_URL") + "/api/catalog/v1/oauth/tokens");
        p.put("warehouse", "lake");
        p.put("credential", "flink:" + required(settings, "LAKE_FLINK_SECRET"));
        p.put("scope", "PRINCIPAL_ROLE:ALL");
        p.put("io-impl", "org.apache.iceberg.aws.s3.S3FileIO");
        p.put("s3.endpoint", required(settings, "S3_URL"));
        p.put("s3.path-style-access", "true");
        p.put("s3.access-key-id", required(settings, "AWS_ACCESS_KEY_ID"));
        p.put("s3.secret-access-key", required(settings, "AWS_SECRET_ACCESS_KEY"));
        p.put("client.region", required(settings, "AWS_REGION"));
        return CatalogLoader.rest("lake", new Configuration(false), p);
    }

    public static String required(Map<String, String> settings, String key) {
        String v = settings.get(key);
        if (v == null || v.isBlank()) throw new IllegalArgumentException("Missing environment variable " + key);
        return v;
    }
}
