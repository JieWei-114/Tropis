import { z } from 'zod';
import { useUrlState } from '../../lib/useUrlState';

/** Whose ledger, and as of which day: a link shows the same to a colleague. */
const viewSchema = z.object({
  user: z.string().max(64).catch(''),
  day: z.iso.date().catch(''),
});

export const usePointsView = () => useUrlState(viewSchema);
