package dev.tropis.flink.lake;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;

class PersonKeyTest {

    private final PersonKey person = new PersonKey("a-key-for-tests-of-32-characters");

    /** The same vectors as data/spark/tests/test_lake.py: both write to one table. */
    @Test
    void makesTheSameKeyAsTheSparkJobs() {
        assertEquals("8616ad0fef27a45fba52d34ba00a044d3be2b63c4569e04b22177a893fcb559c", person.of("acme", "u-1"));
        assertEquals("0ed24e555e9e316a02b312f5886f120ae0cdac3fa18bbde72b6f1519881f70a3", person.of("t\u00e9nant", "\u7528\u6237"));
    }

    @Test
    void keepsTenantAndUserApart() {
        assertNotEquals(person.of("ab", "c"), person.of("a", "bc"));
    }
}
