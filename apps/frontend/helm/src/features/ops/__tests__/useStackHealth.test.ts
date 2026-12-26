import { createElement, type ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('../../../lib/api', () => ({ getStack: vi.fn() }));

import { Code, ConnectError } from '@tropis/sdk';
import * as api from '../../../lib/api';
import { useStackHealth } from '../api/queries';

const getStack = api.getStack as Mock;

const stack = (...capabilities: [string, string, string][]) => ({
  role: 'all',
  status: 'ok',
  capabilities: capabilities.map(([name, adapter, status]) => ({
    name,
    adapter,
    status,
    required: false,
  })),
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient();
  return createElement(QueryClientProvider, { client }, children);
}

const statusOf = (
  services: Array<{ name: string; status: string }>,
  name: string,
) => services.find((s) => s.name === name)?.status;

describe('useStackHealth', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('reads capabilities and requires the adapter a card names', async () => {
    getStack.mockResolvedValue(
      stack(
        ['documents', 'mongodb', 'up'],
        ['cache', 'redis', 'up'],
        ['search', 'elasticsearch', 'down'],
        // The card says SeaweedFS; the adapter is the S3 API it speaks. It asked
        // for the store's own name, so the card was down whatever the server said.
        ['objects', 's3', 'up'],
      ),
    );
    const { result } = renderHook(() => useStackHealth(), { wrapper });
    await waitFor(() => expect(result.current.lastChecked).not.toBeNull());
    const s = result.current.services;
    expect(statusOf(s, 'backend')).toBe('up');
    expect(statusOf(s, 'mongo')).toBe('up');
    expect(statusOf(s, 'redis')).toBe('up');
    expect(statusOf(s, 'seaweedfs')).toBe('up');
    expect(statusOf(s, 'elasticsearch')).toBe('down');
  });

  // With the settings of a fresh clone the key-value store is Redis, and the
  // page said Aerospike was not answering.
  it('does not call a part down that this deployment does not use', async () => {
    getStack.mockResolvedValue(
      stack(
        ['kv', 'redis', 'up'],
        // The broker that is in use is down: that says nothing about Pulsar.
        ['messaging', 'kafka', 'down'],
        ['vector', 'disabled', 'disabled'],
      ),
    );
    const { result } = renderHook(() => useStackHealth(), { wrapper });
    await waitFor(() => expect(result.current.lastChecked).not.toBeNull());
    const s = result.current.services;
    expect(statusOf(s, 'aerospike')).toBe('unused');
    expect(statusOf(s, 'pulsar')).toBe('unused');
    expect(statusOf(s, 'pgvector')).toBe('unused');
  });

  it('does not call a capability down that the answering role does not load', async () => {
    getStack.mockResolvedValue(stack(['documents', 'mongodb', 'up']));
    const { result } = renderHook(() => useStackHealth(), { wrapper });
    await waitFor(() =>
      expect(statusOf(result.current.services, 'seaweedfs')).toBe('unknown'),
    );
  });

  it('tells a user who may not ask apart from an outage, and stops asking', async () => {
    vi.useFakeTimers();
    getStack.mockRejectedValue(new ConnectError('no', Code.PermissionDenied));
    try {
      const { result } = renderHook(() => useStackHealth(), { wrapper });
      await vi.advanceTimersByTimeAsync(35_000);
      expect(result.current.forbidden).toBe(true);
      expect(statusOf(result.current.services, 'backend')).toBe('up');
      expect(statusOf(result.current.services, 'redis')).toBe('unknown');
      expect(getStack).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks everything unreachable when the backend cannot be reached', async () => {
    getStack.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useStackHealth(), { wrapper });
    await waitFor(() =>
      expect(statusOf(result.current.services, 'redis')).toBe('unreachable'),
    );
  });

  // Reproduces the gap: the 10 s poll kept running in a hidden tab.
  it('stops polling while the tab is in the background', async () => {
    vi.useFakeTimers();
    getStack.mockResolvedValue(stack());
    try {
      renderHook(() => useStackHealth(), { wrapper });
      await vi.advanceTimersByTimeAsync(0); // the first probe, on mount
      focusManager.setFocused(false);
      await vi.advanceTimersByTimeAsync(35_000);
      expect(getStack).toHaveBeenCalledTimes(1);
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });
});
