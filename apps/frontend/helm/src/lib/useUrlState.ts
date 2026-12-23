import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import type { z } from 'zod';

/**
 * State kept in the page's query string, for what someone would want back
 * after a reload, with the Back button or from a link they were sent: a
 * search, a filter, a selection. What nobody would link to (an open menu, a
 * half-typed form) stays in useState.
 *
 * A URL is input like any other, so `schema` parses it: every field needs a
 * `.catch()` for the value it takes when the URL says something else, and an
 * empty string leaves the URL. Parameters the schema does not know are kept.
 * Define the schema outside the component.
 */
export function useUrlState<T extends Record<string, string>>(
  schema: z.ZodType<T>,
): [T, (patch: Partial<T>, options?: { replace?: boolean }) => void] {
  const [params, setParams] = useSearchParams();
  const state = useMemo(
    () => schema.parse(Object.fromEntries(params)),
    [schema, params],
  );
  const set = useCallback(
    (patch: Partial<T>, options?: { replace?: boolean }) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries<string | undefined>(patch)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      }, options),
    [setParams],
  );
  return [state, set];
}
