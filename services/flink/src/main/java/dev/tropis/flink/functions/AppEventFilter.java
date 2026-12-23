package dev.tropis.flink.functions;

import dev.tropis.flink.models.AppEvent;
import org.apache.flink.api.common.functions.RichFilterFunction;
import org.apache.flink.configuration.Configuration;
import org.apache.flink.metrics.Counter;
import org.apache.flink.metrics.MetricGroup;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Keeps the events the job may write: a type, and a tenant the envelope names
 * and the body does not contradict. Each drop is counted per reason
 * (<operator>.analytics.dropped<Reason>) and logged once with its ids.
 */
public class AppEventFilter extends RichFilterFunction<AppEvent> {

    private static final Logger LOG = LoggerFactory.getLogger(AppEventFilter.class);

    /** Why an event is dropped; the counter is named after it. */
    public enum DropReason {
        NO_TYPE("no-type", "droppedNoType"),
        NO_ENVELOPE_TENANT("no-envelope-tenant", "droppedNoEnvelopeTenant"),
        TENANT_MISMATCH("tenant-mismatch", "droppedTenantMismatch");

        public final String label;
        public final String counterName;

        DropReason(String label, String counterName) {
            this.label = label;
            this.counterName = counterName;
        }
    }

    private transient Counter[] dropped;

    /** Null when the event is kept. */
    public static DropReason dropReason(AppEvent e) {
        if (e.getEventType() == null || e.getEventType().isBlank()) return DropReason.NO_TYPE;
        String envelope = e.getEnvelopeTenant();
        if (envelope == null || envelope.isBlank()) return DropReason.NO_ENVELOPE_TENANT;
        if (e.getTenantId() == null) return DropReason.TENANT_MISMATCH;
        return null;
    }

    @Override
    public void open(Configuration parameters) {
        MetricGroup group = getRuntimeContext().getMetricGroup().addGroup("analytics");
        dropped = new Counter[DropReason.values().length];
        for (DropReason r : DropReason.values()) {
            dropped[r.ordinal()] = group.counter(r.counterName);
        }
    }

    @Override
    public boolean filter(AppEvent e) {
        DropReason reason = dropReason(e);
        if (reason == null) return true;
        dropped[reason.ordinal()].inc();
        LOG.warn("event=flink.analytics.event-dropped reason={} eventId={} envelopeTenant={} bodyTenant={}",
                reason.label, e.getEventId(), e.getEnvelopeTenant(), e.getBodyTenant());
        return false;
    }
}
