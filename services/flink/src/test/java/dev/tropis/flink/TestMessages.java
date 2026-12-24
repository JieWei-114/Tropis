package dev.tropis.flink;

import org.apache.flink.connector.pulsar.source.reader.deserializer.PulsarDeserializationSchema.PulsarInitializationContext;
import org.apache.pulsar.client.api.Message;
import org.apache.pulsar.client.api.MessageId;

import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/** Pulsar messages and the context a deserializer opens with, for tests. */
public final class TestMessages {

    private TestMessages() {}

    @SuppressWarnings("unchecked")
    public static Message<byte[]> message(String body, String tenant) {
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

    public static PulsarInitializationContext context(TestMetrics metrics) {
        return (PulsarInitializationContext) Proxy.newProxyInstance(
                PulsarInitializationContext.class.getClassLoader(),
                new Class<?>[] {PulsarInitializationContext.class},
                (proxy, method, args) -> {
                    if ("getMetricGroup".equals(method.getName())) return metrics;
                    throw new UnsupportedOperationException(method.getName());
                });
    }
}
