import { Code } from '@connectrpc/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../api';
import { createEventStream } from '../../realtime/index';
import type { RealtimeEvent } from '../../realtime/index';
import { createMockBackend, MOCK_PASSWORD } from '../index';

/** The SDK as an app uses it, with the mock where the network would be. */
function client(backend = createMockBackend({ users: 45 })) {
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) =>
    backend.handle(new Request(input, init)),
  );
  return createApi({
    rpcBaseUrl: 'http://rpc.test',
    adminRpcBaseUrl: 'http://admin.test',
    restBaseUrl: 'http://api.test',
    tenantId: 'dev',
  });
}

describe('mock backend', () => {
  let api: ReturnType<typeof client>;
  beforeEach(() => {
    api = client();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('signs in, pages through the directory and edits it', async () => {
    // Arrange
    await api.login('admin@example.com', MOCK_PASSWORD);
    const first = await api.admin.listUsers({ pageSize: 20 });

    // Act
    const last = await api.admin.listUsers({ pageSize: 20, pageToken: '40' });
    const made = await api.admin.createUser({
      name: 'New Person',
      email: 'new@example.com',
      password: 'password123',
    });
    await api.admin.updateUser(made.id, { name: 'Renamed' });

    // Assert
    expect(first).toMatchObject({ totalSize: 45, nextPageToken: '20' });
    expect(last.users).toHaveLength(5);
    expect(last.nextPageToken).toBe('');
    expect((await api.admin.searchUsers('renamed'))[0]?.id).toBe(made.id);
  });

  it('keeps each role to what it may do', async () => {
    await api.login('member@example.com', MOCK_PASSWORD);
    expect((await api.fetchCurrentUser()).permissions).not.toContain(
      'user:list',
    );
    await expect(api.admin.listUsers({})).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });

  it('keeps failed work to operators and the audit log to admins', async () => {
    await api.login('admin@example.com', MOCK_PASSWORD);
    const first = await api.admin.listAuditEntries({ pageSize: 10 });
    const next = await api.admin.listAuditEntries({
      pageSize: 10,
      pageToken: first.nextPageToken,
    });
    expect(first.entries).toHaveLength(10);
    expect(next.entries[0].id).not.toBe(first.entries[0].id);
    await expect(api.admin.listDeadMessages()).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });

    await api.login('operator@example.com', MOCK_PASSWORD);
    const { messages } = await api.admin.listDeadMessages();
    const { topic, id } = messages[0];
    expect(await api.admin.redriveMessages({ topic, id })).toBe(1);
    expect(await api.admin.redriveMessages({ topic, id })).toBe(0);
    await expect(api.admin.listAuditEntries()).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });

  it('restores the session from its storage, until a logout', async () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    };
    const reload = () => client(createMockBackend({ storage }));
    await reload().login('admin@example.com', MOCK_PASSWORD);

    const next = reload();
    await expect(next.restoreSession()).resolves.toBe(true);
    await next.logout();
    await expect(reload().restoreSession()).resolves.toBe(false);
  });

  it('pages through the events, newest first, past ones that arrive', async () => {
    await api.login('admin@example.com', MOCK_PASSWORD);

    const first = await api.listEvents({ pageSize: 30, eventType: 'error' });
    await api.fireEvent('error', 'u1', {});
    const second = await api.listEvents({
      pageSize: 30,
      eventType: 'error',
      pageToken: first.nextPageToken,
    });

    const all = [...first.events, ...second.events];
    expect(new Set(all.map((e) => e.eventId)).size).toBe(60);
    expect(all.every((e) => e.eventType === 'error')).toBe(true);
    const times = all.map((e) => e.timestamp);
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it('keeps a ledger: what somebody has now, had then, and may not spend', async () => {
    await api.login('admin@example.com', MOCK_PASSWORD);
    const [user] = (await api.admin.listUsers({})).users;
    const userId = user!.id;
    const made = await api.admin.grantPoints({
      userId,
      points: 40,
      reason: 'other',
    });
    expect(made).toMatchObject({ change: 40, balance: 500, undoneBy: null });

    const undo = await api.admin.reversePointsEntry({ userId, number: 4 });
    expect(undo).toMatchObject({ undoes: 4, reason: null, balance: 460 });
    const { entries } = await api.admin.listPointsEntries({ userId });
    expect(entries.map((e) => e.undoneBy)).toEqual([null, 5, null, null, null]);

    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
    await expect(
      api.admin.getPointsAccount(userId, tenDaysAgo),
    ).resolves.toMatchObject({ balance: 380, entryCount: 2 });
    await expect(
      api.admin.spendPoints({ userId, points: 461, reason: 'purchase' }),
    ).rejects.toMatchObject({ code: Code.FailedPrecondition });
  });

  it('pushes the event it recorded', async () => {
    await api.login('admin@example.com', MOCK_PASSWORD);
    const events = createEventStream({
      baseUrl: 'http://api.test',
      session: api.session,
    });
    const heard: RealtimeEvent[] = [];
    let opened = () => {};
    const open = new Promise<void>((resolve) => (opened = resolve));
    const stop = events.subscribe(
      (e) => heard.push(e),
      (isOpen) => isOpen && opened(),
    );
    await open;

    const sent = await api.fireEvent('purchase', 'u1', {});

    await vi.waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0].payload).toMatchObject({
      case: 'analyticsDigest',
      value: {
        counts: { purchase: 1 },
        sample: [{ eventId: sent.eventId, eventType: 'purchase' }],
      },
    });
    stop();
  });
});
