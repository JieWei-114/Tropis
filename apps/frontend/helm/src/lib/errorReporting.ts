import { TRACKING_EVENTS } from '@tropis/shared';
import { reportError } from './telemetry';
import { tracker } from './tracking';

/**
 * A lazy route chunk that failed to load. It almost always means a deploy
 * replaced the files the open tab still points at, so retrying the render
 * cannot help; reloading the page fetches the current ones.
 */
export function isChunkLoadError(error: Error): boolean {
  return (
    error.name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
      error.message,
    )
  );
}

/**
 * The one place a caught UI error is reported: the console for whoever has
 * devtools open, telemetry with the stack for whoever fixes it, and the
 * tracking pipeline (`ui.error`) for how many users it reached. The message is not sent, since it can hold user
 * data; the error name, the boundary and the route say where to look.
 */
export function reportUiError(
  error: Error,
  boundary: string,
  componentStack?: string | null,
): void {
  console.error(`[ErrorBoundary:${boundary}]`, error, componentStack);
  reportError(error, 'boundary', { boundary });
  try {
    tracker.track(TRACKING_EVENTS.UI_ERROR.name, {
      boundary,
      route: window.location.pathname,
      errorName: error.name,
      chunkLoad: isChunkLoadError(error),
    });
  } catch {
    // Reporting must never turn one error into two; the console has it.
  }
}
