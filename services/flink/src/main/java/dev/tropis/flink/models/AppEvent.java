package dev.tropis.flink.models;

import java.io.Serializable;

/**
 * One analytics event, as AppEventDeserializer builds it from a message on the
 * analytics topic. The body is the event data the outbox relay publishes
 * (CloudEvents binary mode; the envelope attributes travel as ce_* message
 * properties):
 * {
 *   "eventId":   "<domain event id>",
 *   "eventType": "page_view",
 *   "userId":    "...",
 *   "metadata":  { ... },
 *   "timestamp": 1712345678000,
 *   "tenantId":  "acme"
 * }
 * Plain String/long fields only, so Flink serializes it as a POJO (by field,
 * not through the getters).
 */
public class AppEvent implements Serializable {

    private String eventId;
    private String eventType;
    private String userId;
    private String tenantId;
    private String payload;
    private long timestamp;

    /** Tenant from the envelope (`ce_tenantid`); never read from the body. */
    private String envelopeTenant;

    public AppEvent() {}

    /** The domain event id; the ClickHouse table deduplicates on it. */
    public String getEventId() {
        return eventId;
    }

    public String getEventType() {
        return eventType;
    }

    public String getUserId() {
        return userId != null ? userId : "";
    }

    /** The tenant the body names, if any (compared, never trusted). */
    public String getBodyTenant() {
        return tenantId;
    }

    public String getEnvelopeTenant() {
        return envelopeTenant;
    }

    /**
     * Owning tenant, taken from the envelope as the Node consumers do. Null
     * when the envelope names none or the body names a different tenant; the
     * job drops such events, since there is no default tenant.
     */
    public String getTenantId() {
        if (envelopeTenant == null || envelopeTenant.isBlank()) return null;
        if (tenantId != null && !tenantId.isBlank() && !tenantId.equals(envelopeTenant)) return null;
        return envelopeTenant;
    }

    /** The event's own metadata as JSON, for the ClickHouse String column. */
    public String getPayload() {
        return payload != null ? payload : "{}";
    }

    /** The event's own timestamp (epoch ms). */
    public long getTimestamp() {
        return timestamp;
    }

    public void setEventId(String v)        { this.eventId = v; }
    public void setEventType(String v)      { this.eventType = v; }
    public void setUserId(String v)         { this.userId = v; }
    public void setTenantId(String v)       { this.tenantId = v; }
    public void setPayload(String v)        { this.payload = v; }
    public void setTimestamp(long v)        { this.timestamp = v; }
    public void setEnvelopeTenant(String v) { this.envelopeTenant = v; }

    /** Identifiers only: user id and payload can carry personal data. */
    @Override
    public String toString() {
        return "AppEvent{eventId='" + eventId + "', eventType='" + eventType
                + "', tenantId='" + getTenantId() + "', timestamp=" + timestamp + "}";
    }
}
