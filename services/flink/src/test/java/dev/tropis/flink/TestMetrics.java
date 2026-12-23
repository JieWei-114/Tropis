package dev.tropis.flink;

import org.apache.flink.metrics.Counter;
import org.apache.flink.metrics.MetricGroup;
import org.apache.flink.metrics.SimpleCounter;
import org.apache.flink.metrics.groups.UnregisteredMetricsGroup;

import java.util.HashMap;
import java.util.Map;

/** A metric group that keeps its counters, so tests can read them. */
public final class TestMetrics extends UnregisteredMetricsGroup {

    public final Map<String, Counter> counters = new HashMap<>();

    @Override
    public Counter counter(String name) {
        return counter(name, new SimpleCounter());
    }

    @Override
    public <C extends Counter> C counter(String name, C counter) {
        counters.put(name, counter);
        return counter;
    }

    @Override
    public MetricGroup addGroup(String name) {
        return this;
    }

    public long count(String name) {
        Counter c = counters.get(name);
        return c == null ? 0 : c.getCount();
    }
}
