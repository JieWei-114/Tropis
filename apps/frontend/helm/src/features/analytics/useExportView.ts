import { z } from 'zod';
import { useUrlState } from '../../lib/useUrlState';

/** The export shown, in the URL: a reload does not lose a file being made. */
const viewSchema = z.object({
  export: z
    .string()
    .regex(/^([0-9a-f]{24})?$/)
    .catch(''),
});

export const useExportView = () => useUrlState(viewSchema);
