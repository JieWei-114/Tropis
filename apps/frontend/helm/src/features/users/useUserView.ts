import { useEffect, useRef } from 'react';
import { z } from 'zod';
import { useDraft } from '../../lib/useDraft';
import { useUrlState } from '../../lib/useUrlState';

/**
 * What the table shows, in the URL: the directory, a search, or the
 * neighbours of one user; above it the map and
 * somebody's invitations. A reload, Back and a shared link all bring it back.
 */
const viewSchema = z.object({
  q: z.string().trim().max(200).catch(''),
  similar: z.string().max(100).catch(''),
  map: z.enum(['', 'open']).catch(''),
  invitations: z.string().max(100).catch(''),
});
const SEARCH_DELAY_MS = 350;

export function useUserView() {
  const [{ q, similar, map, invitations }, setView] = useUrlState(viewSchema);
  // What is being typed; it becomes `q` once the typing pauses.
  const box = useDraft(q);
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
    text: box.text,
    // Replaces the entry, or Back would step through every pause in typing.
    search(text: string, composing = false) {
      box.type(text);
      stop();
      if (composing) return;
      const show = () => {
        timer.current = null;
        box.sent(text.trim());
        setView({ q: text.trim(), similar: '' }, { replace: true });
      };
      if (text.trim()) timer.current = setTimeout(show, SEARCH_DELAY_MS);
      else show();
    },
    /** `below`: chosen in the map, which stays in sight above the list. */
    showSimilarTo(userId: string, below = false) {
      stop();
      box.type('');
      setView({ similar: userId, q: '' }, { scrollToTop: !below });
    },
    mapOpen: map === 'open',
    toggleMap: () => setView({ map: map ? '' : 'open' }, { replace: true }),
    /** Whose invitations are shown above the table; null: nobody's. */
    invitationsOf: invitations || null,
    showInvitationsOf: (userId: string) =>
      setView({ invitations: userId }, { scrollToTop: true }),
    hideInvitations: () => setView({ invitations: '' }, { replace: true }),
    showDirectory: () => setView({ similar: '' }, { scrollToTop: true }),
  };
}
