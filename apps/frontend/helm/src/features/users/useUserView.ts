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
  /**
   * Sets the view, with the search still waiting for a pause in the typing.
   * Left to its timer, it would put back the URL it was typed on.
   */
  const show = (...[patch, options]: Parameters<typeof setView>) => {
    const waiting = timer.current !== null && patch.q === undefined;
    stop();
    if (!waiting) return setView(patch, options);
    const typed = box.text.trim();
    box.sent(typed);
    setView({ q: typed, similar: '', ...patch }, options);
  };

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
      const send = () => {
        timer.current = null;
        box.sent(text.trim());
        setView({ q: text.trim(), similar: '' }, { replace: true });
      };
      if (text.trim()) timer.current = setTimeout(send, SEARCH_DELAY_MS);
      else send();
    },
    /** `below`: chosen in the map, which stays in sight above the list. */
    showSimilarTo(userId: string, below = false) {
      box.type('');
      show({ similar: userId, q: '' }, { scrollToTop: !below });
    },
    mapOpen: map === 'open',
    toggleMap: () => show({ map: map ? '' : 'open' }, { replace: true }),
    /** Whose invitations are shown above the table; null: nobody's. */
    invitationsOf: invitations || null,
    showInvitationsOf: (userId: string) =>
      show({ invitations: userId }, { scrollToTop: true }),
    hideInvitations: () => show({ invitations: '' }, { replace: true }),
    showDirectory: () => show({ similar: '' }, { scrollToTop: true }),
  };
}
