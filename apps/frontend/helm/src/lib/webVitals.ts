/**
 * Core Web Vitals reporting.
 *
 * Measures the metrics Google uses for ranking (and that Lighthouse scores) for
 * real users, and sends them two ways: to telemetry, where the console's speed
 * has an objective and an alert, for every page load; and to event tracking
 * (Pulsar -> ClickHouse), next to what users did, where they consented.
 *
 *   LCP — Largest Contentful Paint (loading)
 *   INP — Interaction to Next Paint (responsiveness; replaced FID in 2024)
 *   CLS — Cumulative Layout Shift (visual stability)
 *   FCP — First Contentful Paint
 *   TTFB — Time To First Byte
 *
 * Call once, after the app mounts. No-ops safely if the tracker is unavailable.
 */

import type { Metric } from 'web-vitals';
import { TRACKING_EVENTS } from '@tropis/shared';
import { recordEvent } from './telemetry';
import { tracker } from './tracking';

function report(metric: Metric): void {
  recordEvent({
    name: 'console.web_vital',
    metric: metric.name,
    rating: metric.rating,
    value: metric.value,
  });
  try {
    tracker.track(TRACKING_EVENTS.PERF_WEB_VITALS.name, {
      metric: metric.name,
      value: Math.round(metric.value),
      rating: metric.rating, // 'good' | 'needs-improvement' | 'poor'
      id: metric.id,
      navigationType: metric.navigationType,
    });
  } catch {
    // Never let telemetry break the app.
  }
}

/**
 * The library comes in a chunk of its own: the browser keeps what it measured
 * before, so nothing is missed and the first page is not held up by it.
 */
export function reportWebVitals(): void {
  import('web-vitals')
    .then(({ onCLS, onINP, onLCP, onFCP, onTTFB }) => {
      onCLS(report);
      onINP(report);
      onLCP(report);
      onFCP(report);
      onTTFB(report);
    })
    .catch((err: unknown) => console.warn('[web vitals] not loaded', err));
}
