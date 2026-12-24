'use client';

import { useActionState } from 'react';
import type { Messages } from '@/lib/messages';
import { POLL_OPTIONS } from '../options';
import { answerPoll } from '../server/answer';

/** A real form: without JavaScript the browser posts it and gets the page back
 *  with the result. */
export function PollForm({ texts }: { texts: Messages['poll'] }) {
  const [result, submit, pending] = useActionState(answerPoll, 'open');

  if (result === 'done') {
    return (
      <p className="poll-result" role="status">
        {texts.done}
      </p>
    );
  }
  return (
    <form className="poll" action={submit}>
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
      <p className="poll-result" role="status">
        {result === 'open' ? '' : texts[result]}
      </p>
    </form>
  );
}
