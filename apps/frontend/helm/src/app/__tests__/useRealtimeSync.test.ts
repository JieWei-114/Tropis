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
import type { WsEvent } from '../../lib/websocket';
import { queryClient } from '../../state/tanstack/queryClient';
import { useRealtimeSync } from '../useRealtimeSync';

const socket = vi.hoisted(() => ({
  onEvent: null as ((e: WsEvent) => void) | null,
  onStatus: null as ((connected: boolean) => void) | null,
  opened: 0,
}));
vi.mock('../../lib/websocket', () => ({
  connectWs: (
    onEvent: (e: WsEvent) => void,
    onStatus: (connected: boolean) => void,
  ) => {
    socket.onEvent = onEvent;
    socket.onStatus = onStatus;
    socket.opened += 1;
    onStatus(false);
    return () => {};
  },
}));

const deliver = (e: WsEvent) => socket.onEvent?.(e);
const status = (connected: boolean) => socket.onStatus?.(connected);

describe('useRealtimeSync', () => {
  let invalidate: MockInstance<typeof queryClient.invalidateQueries>;
  beforeEach(() => {
    socket.opened = 0;
    invalidate = vi
      .spyOn(queryClient, 'invalidateQueries')
      .mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  // Reproduces the gap: user events only showed a toast, so the open list
  // kept the old rows until something else refetched it.
  it('refetches the users queries on a user event and still hands it on', () => {
    const onEvent = vi.fn();
    renderHook(() => useRealtimeSync(true, onEvent));
    const event: WsEvent = { name: 'user.updated', data: { userId: 'u1' } };

    act(() => deliver(event));
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['users'],
    });
    expect(onEvent).toHaveBeenCalledWith(event);
  });

  // Reproduces the gap: after a reconnect nothing refetched what was pushed
  // while the socket was down.
  it('refetches what is on screen after a reconnect, not on the first connect', () => {
    const { result } = renderHook(() => useRealtimeSync(true, vi.fn()));

    act(() => status(true));
    expect(result.current).toBe(true);
    expect(invalidate).not.toHaveBeenCalled();

    act(() => status(false));
    expect(result.current).toBe(false);
    act(() => status(true));
    expect(invalidate).toHaveBeenCalledWith({
      refetchType: 'active',
    });
  });

  it('keeps the socket when the handler changes, and uses the new one', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ onEvent }) => useRealtimeSync(true, onEvent),
      { initialProps: { onEvent: first } },
    );
    act(() => status(true));
    // A language switch gives a new handler; the socket stays as it is.
    rerender({ onEvent: second });
    act(() => deliver({ name: 'notification', data: { message: 'hi' } }));
    expect(socket.opened).toBe(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
