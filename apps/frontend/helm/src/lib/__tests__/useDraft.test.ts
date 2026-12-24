import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useDraft } from '../useDraft';

const show = (value: string) =>
  renderHook(({ value }) => useDraft(value), { initialProps: { value } });

// Reproduces the gap: the trimmed search came back from the URL into the box,
// so "Aisha" + a pause + "Tan" became "AishaTan".
it('keeps the space, and what was typed while the value was on its way', () => {
  const { result, rerender } = show('');
  act(() => result.current.type('aisha '));
  act(() => result.current.sent('aisha'));
  act(() => result.current.type('aisha t'));
  rerender({ value: 'aisha' });
  expect(result.current.text).toBe('aisha t');
});

it('gives way to a value from elsewhere, to the same one as well', () => {
  const { result, rerender } = show('');
  act(() => result.current.type('ben '));
  act(() => result.current.sent('ben'));
  rerender({ value: 'ben' });
  rerender({ value: '' }); // Back
  expect(result.current.text).toBe('');
});
