/** Analytics event types (`data.eventType` of analytics.event.recorded). */
export const ANALYTICS_EVENT_TYPES = {
  PAGE_VIEW: 'page_view',
  BUTTON_CLICK: 'button_click',
  API_CALL: 'api_call',
  ERROR: 'error',
  PURCHASE: 'purchase',
} as const;

export type AnalyticsEventType =
  (typeof ANALYTICS_EVENT_TYPES)[keyof typeof ANALYTICS_EVENT_TYPES];

export function isAnalyticsEventType(
  value: unknown,
): value is AnalyticsEventType {
  return (
    typeof value === 'string' &&
    (Object.values(ANALYTICS_EVENT_TYPES) as string[]).includes(value)
  );
}
