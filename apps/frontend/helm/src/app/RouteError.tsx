import { useEffect } from 'react';
import { useRouteError } from 'react-router';
import { ErrorFallback } from '../features/errors';
import { reportUiError } from '../lib/errorReporting';

const asError = (thrown: unknown): Error =>
  thrown instanceof Error ? thrown : new Error(String(thrown));

/**
 * What the router caught itself, outside the boundaries of the pages: without
 * it, the router shows a stack trace of its own.
 */
export function RouteError() {
  const thrown = useRouteError();
  useEffect(() => reportUiError(asError(thrown), 'router'), [thrown]);
  return (
    <ErrorFallback
      error={asError(thrown)}
      variant="page"
      onRetry={() => window.location.reload()}
    />
  );
}
