package dev.tropis.flink.lake;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.regex.Pattern;

/**
 * Takes email addresses out of what a client may write as it likes (a page's
 * address, an event's properties): the plainest sign of who somebody is, and
 * anybody who can send an event can put one there.
 */
public final class Emails {

    // The @ may be percent-encoded, as in /reset?email=ada%40example.com. The
    // limit of 64 keeps a long text without an @ from being read over and over.
    // The same in data/spark/lake.py and data/quality/bronze_checks.py.
    private static final Pattern EMAIL =
            Pattern.compile("[A-Za-z0-9._%+-]{1,64}(?:@|%40)(?:[A-Za-z0-9-]+\\.)+[A-Za-z]{2,}");
    static final String MASK = "[email]";

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private Emails() {}

    public static String mask(String text) {
        return EMAIL.matcher(text).replaceAll(MASK);
    }

    /** In the names and texts, not in the printed JSON: there an \n would count as part of the address. */
    public static JsonNode mask(JsonNode node) {
        if (node.isTextual()) return MAPPER.getNodeFactory().textNode(mask(node.textValue()));
        if (node.isArray()) {
            ArrayNode array = MAPPER.createArrayNode();
            node.forEach(n -> array.add(mask(n)));
            return array;
        }
        if (!node.isObject()) return node;
        ObjectNode object = MAPPER.createObjectNode();
        node.fields().forEachRemaining(f -> object.set(mask(f.getKey()), mask(f.getValue())));
        return object;
    }
}
