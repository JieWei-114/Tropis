package dev.tropis.flink.lake;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HexFormat;

/**
 * What the lake calls a person: HMAC-SHA256 of tenant and user id. A plain
 * hash would not do, since whoever has a list of user ids could hash them all
 * and look each up; without the key they cannot. The key must stay the same:
 * under another one, the same person is a stranger to their older rows.
 */
public final class PersonKey {

    /** Shorter keys are guessable, and a missing one must not go unnoticed. */
    static final int MIN_KEY_LENGTH = 32;

    private final Mac mac;

    public PersonKey(String key) {
        if (key == null || key.length() < MIN_KEY_LENGTH) {
            throw new IllegalArgumentException("The person key needs at least " + MIN_KEY_LENGTH + " characters");
        }
        try {
            mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e); // every JVM has HmacSHA256
        }
    }

    /** Null for nobody. Not thread-safe, as a Flink operator is not shared. */
    public String of(String tenantId, String userId) {
        if (userId == null || userId.isEmpty()) return null;
        mac.update(tenantId.getBytes(StandardCharsets.UTF_8));
        mac.update((byte) 0); // so ("ab", "c") and ("a", "bc") differ
        return HexFormat.of().formatHex(mac.doFinal(userId.getBytes(StandardCharsets.UTF_8)));
    }
}
