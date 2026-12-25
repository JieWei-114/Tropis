import {
  backendRpcUrl,
  backendUrl,
  consoleUrl,
  otlpBrowserUrl,
  releasesUrl,
  siteUrl,
} from './lib/site';

/**
 * Next calls it once as the server starts. A missing or broken URL ends the process
 * there: thrown, it would only be logged, and the pod would stay up.
 */
export async function register(): Promise<void> {
  // A block, not an early return: that keeps the tracer out of the middleware's
  // bundle, which this file is part of too.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      siteUrl();
      consoleUrl();
      backendUrl();
      backendRpcUrl();
      releasesUrl();
      otlpBrowserUrl();
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
    if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
      const { startTracing } = await import('./lib/tracing');
      startTracing();
    }
  }
}
