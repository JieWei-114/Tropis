package dev.tropis.flink.lake;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LineageTest {

    @Test
    void namesTheTableAsDbtDoes() throws Exception {
        AtomicReference<String> body = new AtomicReference<>("");
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/v1/lineage", exchange -> {
            body.set(new String(exchange.getRequestBody().readAllBytes()));
            exchange.sendResponseHeaders(201, -1);
            exchange.close();
        });
        server.start();
        try {
            Lineage.report(Map.of("OPENLINEAGE_URL", "http://127.0.0.1:" + server.getAddress().getPort()),
                    "Job", "kafka://k:1", "topic", "domain_events");
        } finally {
            server.stop(0);
        }
        assertTrue(body.get().contains("\"name\":\"lake.bronze.domain_events\""), body.get());
        assertTrue(body.get().contains("\"namespace\":\"trino://trino:8080\""), body.get());
    }

    @Test
    void neverStopsAJob() {
        assertDoesNotThrow(() -> Lineage.report(Map.of("OPENLINEAGE_URL", "http://127.0.0.1:1"), "Job", "s", "t", "x"));
        assertDoesNotThrow(() -> Lineage.report(Map.of("OPENLINEAGE_URL", "not a url"), "Job", "s", "t", "x"));
    }
}
