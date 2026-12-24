import { z } from 'zod';
import { ANALYTICS_EVENT_TYPES } from '@tropis/shared';
import { useUrlState } from '../../lib/useUrlState';

/** What the explorer shows, in the URL: a link brings the same events up. */
const viewSchema = z.object({
  type: z.enum(['', ...Object.values(ANALYTICS_EVENT_TYPES)]).catch(''),
  user: z.string().trim().max(128).catch(''),
});

export const useEventView = () => useUrlState(viewSchema);
