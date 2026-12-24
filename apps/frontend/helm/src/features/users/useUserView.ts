import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useUrlState } from '../../lib/useUrlState';

/**
 * What the table shows, in the URL: the directory, a search, or the
 * neighbours of one user. A reload, Back and a shared link all bring it back.
 */
const viewSchema = z.object({
  q: z.string().trim().max(200).catch(''),
  similar: z.string().max(100).catch(''),
  map: z.enum(['', 'open']).catch(''),
});
const SEARCH_DELAY_MS = 350;

export function useUserView() {
  const [{ q, similar, map }, setView] = useUrlState(viewSchema);
  // What is being typed; it becomes `q` once the typing pauses.
  const [typed, setTyped] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);

  return {
    q,
    similarTo: similar || null,
    /** The search box: what is typed, else the search on screen. */
    text: typed ?? q,
    // Replaces the entry, or Back would step through every pause in typing.
    search(text: string) {
      setTyped(text);
      stop();
      const show = () => {
        timer.current = null;
        // From here on the box follows the URL (Back, a link).
        setTyped(null);
        setView({ q: text.trim(), similar: '' }, { replace: true });
      };
      if (text.trim()) timer.current = setTimeout(show, SEARCH_DELAY_MS);
      else show();
    },
    showSimilarTo(userId: string) {
      stop();
      setTyped(null);
      setView({ similar: userId, q: '' });
    },
    mapOpen: map === 'open',
    toggleMap: () => setView({ map: map ? '' : 'open' }, { replace: true }),
    showDirectory: () => setView({ similar: '' }),
  };
}
