package dev.tropis.flink.functions;

import dev.tropis.flink.functions.AppEventFilter.DropReason;
import dev.tropis.flink.models.AppEvent;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class AppEventFilterTest {

    static AppEvent event(String type, String envelopeTenant, String bodyTenant) {
        AppEvent e = new AppEvent();
        e.setEventId("e1");
        e.setEventType(type);
        e.setEnvelopeTenant(envelopeTenant);
        e.setTenantId(bodyTenant);
        return e;
    }

    @Test
    void keepsAnEventWhoseEnvelopeNamesItsTenant() {
        assertNull(AppEventFilter.dropReason(event("page_view", "acme", null)));
        assertNull(AppEventFilter.dropReason(event("page_view", "acme", "acme")));
    }

    @Test
    void dropsAnEventWithoutType() {
        assertEquals(DropReason.NO_TYPE, AppEventFilter.dropReason(event(null, "acme", null)));
        assertEquals(DropReason.NO_TYPE, AppEventFilter.dropReason(event(" ", "acme", null)));
    }

    @Test
    void dropsAnEventWithoutEnvelopeTenantEvenIfTheBodyNamesOne() {
        // There is no default tenant, and the body is never trusted for it.
        assertEquals(DropReason.NO_ENVELOPE_TENANT, AppEventFilter.dropReason(event("t", null, "acme")));
        assertEquals(DropReason.NO_ENVELOPE_TENANT, AppEventFilter.dropReason(event("t", "", null)));
    }

    @Test
    void dropsAnEventWhoseBodyNamesAnotherTenant() {
        assertEquals(DropReason.TENANT_MISMATCH, AppEventFilter.dropReason(event("t", "acme", "other")));
    }
}
