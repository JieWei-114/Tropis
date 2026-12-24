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
import { recordEvent } from '../../lib/telemetry';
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
vi.mock('../../lib/telemetry', () => ({ recordEvent: vi.fn() }));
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
    ['userCreated', [['users'], ['onboarding']]],
    ['userUpdated', [['users'], ['me']]],
  ])('refetches what a %s event changed, and hands it on', (name, keys) => {
    const onEvent = vi.fn();
    renderHook(() => useRealtimeSync(onEvent));
    deliver({ case: name, value: { userId: 'u1' } });
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toEqual(keys);
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  // The stream resumes, so a reconnect alone means nothing was missed.
  it('refetches what is on screen when told to, not on a reconnect', () => {
    const { result } = renderHook(() => useRealtimeSync(vi.fn()));
    for (const open of [true, false, true]) {
      act(() => server.onStatus?.(open));
      expect(result.current).toBe(open);
    }
    expect(invalidate).not.toHaveBeenCalled();

    deliver({ case: 'resync', value: {} });
    const [{ refetchType, predicate }] = invalidate.mock.calls[0] as [
      { refetchType: string; predicate: (q: object) => boolean },
    ];
    expect(refetchType).toBe('active');
    // Not the event explorer, which would read each of its pages again and
    // move the rows under whoever reads them.
    expect(predicate({ meta: undefined })).toBe(true);
    expect(predicate({ meta: { resync: false } })).toBe(false);
  });

  it('keeps the stream when the handler changes, and uses the new one', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ onEvent }) => useRealtimeSync(onEvent), {
      initialProps: { onEvent: first },
    });
    // A language switch gives a new handler; the stream stays as it is.
    rerender({ onEvent: second });
    deliver({ case: 'notification', value: { message: 'hi' } });
    expect(server.opened).toBe(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('says each minute whether live data is live, while somebody looks', () => {
    vi.useFakeTimers();
    const visible = vi.spyOn(document, 'visibilityState', 'get');
    const { unmount } = renderHook(() => useRealtimeSync(vi.fn()));
    act(() => server.onStatus?.(true));
    vi.advanceTimersByTime(60_000);
    act(() => server.onStatus?.(false));
    vi.advanceTimersByTime(60_000);
    visible.mockReturnValue('hidden');
    vi.advanceTimersByTime(60_000);
    unmount();
    visible.mockReturnValue('visible');
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    expect(vi.mocked(recordEvent).mock.calls.map(([e]) => e)).toEqual([
      { name: 'console.live', open: true },
      { name: 'console.live', open: false },
    ]);
  });

  it('knows who is online while signed in, and nothing after', () => {
    const { unmount } = renderHook(() => useRealtimeSync(vi.fn()));
    act(() => server.onOnline?.(new Map([['u1', 'away']])));
    expect(usePresenceStore.getState().online?.get('u1')).toBe('away');
    unmount();
    expect(usePresenceStore.getState().online).toBeNull();
    expect(server.closed).toBe(2);
  });
});
