package dev.tropis.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CrashReportsPluginTest {

    @Test
    public void aStackSaysWhereAndNotWhatWasTyped() {
        Throwable error = new RuntimeException("for bob@example.com", new IllegalStateException("alice@example.com"));

        String stack = CrashReportsPlugin.stack(error);

        assertTrue(stack.startsWith("java.lang.RuntimeException\n    at dev.tropis.app.CrashReportsPluginTest."));
        assertTrue(stack.contains("Caused by: java.lang.IllegalStateException\n"));
        assertFalse(stack.contains("example.com"));
    }
}
