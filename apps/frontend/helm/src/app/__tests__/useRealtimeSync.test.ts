import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { OnlineUsers, RealtimeEvent } from '../../lib/realtime';
import { queryClient } from '../../state/tanstack/queryClient';
import { usePresenceStore } from '../../state/zustand/presenceStore';
import { useRealtimeSync } from '../useRealtimeSync';

const server = vi.hoisted(() => ({
  onEvent: null as ((e: RealtimeEvent) => void) | null,
  onStatus: null as ((open: boolean) => void) | null,
  onOnline: null as ((online: OnlineUsers | null) => void) | null,
  opened: 0,
  closed: 0,
}));
vi.mock('../../lib/realtime', () => ({
  eventStream: {
    subscribe: (
      onEvent: (e: RealtimeEvent) => void,
      onStatus: (open: boolean) => void,
    ) => {
      Object.assign(server, { onEvent, onStatus });
      server.opened += 1;
      return () => (server.closed += 1);
    },
  },
  presence: {
    subscribe: (onOnline: (online: OnlineUsers | null) => void) => {
      server.onOnline = onOnline;
      return () => (server.closed += 1);
    },
  },
}));

const deliver = (payload: object) =>
  act(() => server.onEvent?.({ payload } as RealtimeEvent));

describe('useRealtimeSync', () => {
  let invalidate: MockInstance<typeof queryClient.invalidateQueries>;
  beforeEach(() => {
    Object.assign(server, { opened: 0, closed: 0 });
    invalidate = vi
      .spyOn(queryClient, 'invalidateQueries')
      .mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['userCreated', [['users'], ['workflows']]],
    ['userUpdated', [['users'], ['me']]],
  ])('refetches what a %s event changed, and hands it on', (name, keys) => {
    const onEvent = vi.fn();
    renderHook(() => useRealtimeSync(true, onEvent));
    deliver({ case: name, value: { userId: 'u1' } });
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toEqual(keys);
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  // The stream resumes, so a reconnect alone means nothing was missed.
  it('refetches what is on screen when told to, not on a reconnect', () => {
    const { result } = renderHook(() => useRealtimeSync(true, vi.fn()));
    for (const open of [true, false, true]) {
      act(() => server.onStatus?.(open));
      expect(result.current).toBe(open);
    }
    expect(invalidate).not.toHaveBeenCalled();

    deliver({ case: 'resync', value: {} });
    expect(invalidate).toHaveBeenCalledWith({ refetchType: 'active' });
  });

  it('keeps the stream when the handler changes, and uses the new one', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ onEvent }) => useRealtimeSync(true, onEvent),
      { initialProps: { onEvent: first } },
    );
    // A language switch gives a new handler; the stream stays as it is.
    rerender({ onEvent: second });
    deliver({ case: 'notification', value: { message: 'hi' } });
    expect(server.opened).toBe(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('knows who is online while signed in, and nothing after', () => {
    const { rerender } = renderHook(
      ({ authed }) => useRealtimeSync(authed, vi.fn()),
      { initialProps: { authed: true } },
    );
    act(() => server.onOnline?.(new Map([['u1', 'away']])));
    expect(usePresenceStore.getState().online?.get('u1')).toBe('away');
    rerender({ authed: false });
    expect(usePresenceStore.getState().online).toBeNull();
    expect(server.closed).toBe(2);
  });
});
