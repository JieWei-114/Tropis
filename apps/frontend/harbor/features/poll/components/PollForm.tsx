'use client';

import { startTransition, useActionState, useEffect, useRef } from 'react';
import type { Messages } from '@/lib/messages';
import { POLL_OPTIONS } from '../options';
import { answerPoll } from '../server/answer';

/** A real form: without JavaScript the browser posts it and gets the page back
 *  with the result. */
export function PollForm({ texts }: { texts: Messages['poll'] }) {
  const [result, submit, pending] = useActionState(answerPoll, 'open');
  const status = useRef<HTMLParagraphElement>(null);
  const done = result === 'done';

  // The button that had the focus is gone with the form.
  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);

  return (
    <div className="poll">
      {!done && (
        <form
          action={submit}
          onSubmit={(event) => {
            // React empties a form after its action; a try that failed should
            // leave the choice where it is.
            event.preventDefault();
            const answer = new FormData(event.currentTarget);
            startTransition(() => submit(answer));
          }}
        >
          <fieldset disabled={pending}>
            <legend className="visually-hidden">{texts.title}</legend>
            {POLL_OPTIONS.map((option) => (
              <label key={option}>
                <input type="radio" name="choice" value={option} required />
                {texts.options[option]}
              </label>
            ))}
          </fieldset>
          <button className="btn btn-primary" disabled={pending}>
            {pending ? texts.sending : texts.submit}
          </button>
        </form>
      )}
      {/* There from the start: a screen reader announces only what changes in
          an element it already knows. */}
      <p className="poll-result" role="status" tabIndex={-1} ref={status}>
        {result === 'open' ? '' : texts[result]}
      </p>
    </div>
  );
}
