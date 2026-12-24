import {
  backendRpcUrl,
  backendUrl,
  consoleUrl,
  releasesUrl,
  siteUrl,
} from './lib/site';

/**
 * Next calls it once as the server starts. A missing or broken URL ends the process
 * there: thrown, it would only be logged, and the pod would stay up.
 */
export function register(): void {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  try {
    siteUrl();
    consoleUrl();
    backendUrl();
    backendRpcUrl();
    releasesUrl();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
