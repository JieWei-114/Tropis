import { beforeEach, describe, expect, it } from 'vitest';
import { createdKey, useToastStore } from '../toastStore';

const titles = () => useToastStore.getState().toasts.map((t) => t.title);

describe('toastStore', () => {
  beforeEach(() => useToastStore.getState().clear());

  // Reproduces the gap: adding a user showed "User created" and, from the
  // realtime channel, "New user" about the same person.
  it.each([
    ['the answer first', ['push', 'announce']],
    ['the event first', ['announce', 'push']],
  ] as const)('tells one thing once: %s', (_name, order) => {
    const key = createdKey('user-1');
    const title = { push: 'User created', announce: 'New user' };
    const store = useToastStore.getState();
    for (const how of order) {
      store[how]({ key, type: 'success', title: title[how] });
    }
    expect(titles()).toEqual(['User created']);
  });

  it('keeps toasts about different things', () => {
    const { push, announce } = useToastStore.getState();
    push({ type: 'success', title: 'Saved' });
    push({ type: 'success', title: 'Saved again' });
    announce({ key: createdKey('user-2'), type: 'success', title: 'New user' });
    expect(titles()).toEqual(['Saved', 'Saved again', 'New user']);
  });
});
