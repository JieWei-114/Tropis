import type { ChangeEvent, CompositionEvent } from 'react';
import { useState } from 'react';

/**
 * A text box that follows a value kept elsewhere (the URL) and still shows
 * exactly what is typed. The value arrives later, and trimmed: put back into
 * the box it would eat the space someone just typed, or what they typed since.
 * So the typing stays when `value` becomes what was sent, and gives way when
 * it becomes something else (Back, a link).
 */
export function useDraft(value: string) {
  const [draft, setDraft] = useState<{
    text: string;
    value: string;
    sent?: string;
  }>({ text: value, value });
  if (draft.value !== value) {
    setDraft({ text: value === draft.sent ? draft.text : value, value });
  }
  return {
    text: draft.text,
    type: (text: string) => setDraft((d) => ({ ...d, text })),
    /** Say what the value is about to become. */
    sent: (text: string) => setDraft((d) => ({ ...d, sent: text })),
  };
}

/**
 * The handlers of a search box. `composing`: a Chinese or Japanese word is
 * still being put together, and its letters so far are nothing to search for.
 */
export function typing(hear: (text: string, composing: boolean) => void) {
  return {
    onChange: (e: ChangeEvent<HTMLInputElement>) =>
      hear(
        e.target.value,
        (e.nativeEvent as Partial<InputEvent>).isComposing ?? false,
      ),
    onCompositionEnd: (e: CompositionEvent<HTMLInputElement>) =>
      hear(e.currentTarget.value, false),
  };
}
