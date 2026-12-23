import { afterEach, describe, expect, it, vi } from 'vitest';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { createApi } from '../api';
import {
  FindAllRequestSchema,
  UpdateUserRequestSchema,
  UserResponseSchema,
  UsersResponseSchema,
} from '../gen/user/v1/user_pb';
import {
  CreateEventRequestSchema,
  EventResponseSchema,
  RecentResponseSchema,
} from '../gen/analytics/v1/analytics_pb';

const proto = (bytes: Uint8Array) =>
  new Response(bytes as Uint8Array<ArrayBuffer>, {
    status: 200,
    headers: { 'content-type': 'application/proto' },
  });

async function bodyOf(init: RequestInit | undefined): Promise<Uint8Array> {
  return new Uint8Array(await new Response(init?.body).arrayBuffer());
}

const api = () =>
  createApi({ rpcBaseUrl: 'http://rpc.test', restBaseUrl: 'http://api.test' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api pagination', () => {
  it('pages users with page_size and page_token, not page and limit', async () => {
    const fetchMock = vi.fn(async () =>
      proto(
        toBinary(
          UsersResponseSchema,
          create(UsersResponseSchema, {
            users: [{ id: 'u1', name: 'A', email: 'a@b.co' }],
            nextPageToken: 'next',
            totalSize: 3,
          }),
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const page = await api().listUsers({ pageSize: 1, pageToken: 'tok' });

    expect(page.nextPageToken).toBe('next');
    expect(page.totalSize).toBe(3);
    expect(page.users.map((u) => u.id)).toEqual(['u1']);
    const calls = fetchMock.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    const req = fromBinary(FindAllRequestSchema, await bodyOf(calls[0]![1]));
    expect(req).toMatchObject({
      pageSize: 1,
      pageToken: 'tok',
      page: 0,
      limit: 0,
    });
  });

  it('sends the current password on update', async () => {
    const fetchMock = vi.fn(async () =>
      proto(
        toBinary(UserResponseSchema, create(UserResponseSchema, { id: 'u1' })),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api().patchUser('u1', {
      password: 'new-pass-1',
      currentPassword: 'old',
    });

    const calls = fetchMock.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    const req = fromBinary(UpdateUserRequestSchema, await bodyOf(calls[0]![1]));
    expect(req.currentPassword).toBe('old');
  });
});

describe('api timestamps', () => {
  it('prefers the Timestamp field over the deprecated epoch-ms one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        proto(
          toBinary(
            RecentResponseSchema,
            create(RecentResponseSchema, {
              events: [
                {
                  eventId: 'a',
                  timestamp: 1n,
                  eventTime: timestampFromMs(2000),
                },
                { eventId: 'b', timestamp: 3000n },
              ],
            }),
          ),
        ),
      ),
    );
    const events = await api().fetchRecent();
    expect(events.map((e) => e.timestamp)).toEqual([2000, 3000]);
  });
});

describe('api analytics', () => {
  const eventFetch = () =>
    vi.fn(async () =>
      proto(
        toBinary(
          EventResponseSchema,
          create(EventResponseSchema, { eventId: 'e1', eventType: 'click' }),
        ),
      ),
    );

  it('sends a fresh idempotency key with every fired event', async () => {
    const fetchMock = eventFetch();
    vi.stubGlobal('fetch', fetchMock);

    await api().fireEvent('button_click', 'u1');
    await api().fireEvent('button_click', 'u1');

    const calls = fetchMock.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    const keys = await Promise.all(
      calls.map(
        async ([, init]) =>
          fromBinary(CreateEventRequestSchema, await bodyOf(init))
            .idempotencyKey,
      ),
    );
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("sends the caller's idempotency key when given", async () => {
    const fetchMock = eventFetch();
    vi.stubGlobal('fetch', fetchMock);

    await api().fireEvent('button_click', 'u1', undefined, 'order-42');

    const calls = fetchMock.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    const req = fromBinary(
      CreateEventRequestSchema,
      await bodyOf(calls[0]![1]),
    );
    expect(req.idempotencyKey).toBe('order-42');
  });
});

describe('api patchUser', () => {
  // Reproduces the gap: without a mask a 0 was read as "not set", so a
  // patch could never set age to 0.
  it('masks exactly the fields given, so a zero is written', async () => {
    const fetchMock = vi.fn(async () =>
      proto(
        toBinary(
          UserResponseSchema,
          create(UserResponseSchema, { id: 'u1', name: 'A', email: 'a@b.co' }),
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api().patchUser('u1', { age: 0 });

    const calls = fetchMock.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    const req = fromBinary(UpdateUserRequestSchema, await bodyOf(calls[0]![1]));
    expect(req.updateMask?.paths).toEqual(['age']);
    expect(req.age).toBe(0);
  });
});
