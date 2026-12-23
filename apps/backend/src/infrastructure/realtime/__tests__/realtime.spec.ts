import { toTenantId } from '../../../kernel/keyspace';
import { LocalPresenceAdapter } from '../adapters/local/local-presence.adapter';
import { LocalRealtimeAdapter } from '../adapters/local/local-realtime.adapter';
import { FeedHub, type FeedEntry, type FeedHistory } from '../feed-hub';
import { FEED_HISTORY_LENGTH } from '../realtime.port';
import { realtimeKeys, tenantRoom, userRoom } from '../realtime.rooms';
import {
  describePresencePort,
  describeRealtimePort,
} from './realtime.conformance';

const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');

describe('realtime rooms and keys', () => {
  it('scopes every room to one tenant', () => {
    expect(tenantRoom(ACME)).toBe('t.acme');
    expect(userRoom(ACME, 'u1')).toBe('t.acme:user:u1');
    expect(userRoom(ACME, 'u1')).not.toBe(userRoom(GLOBEX, 'u1'));
  });

  it('escapes ids so a user id cannot forge another room or key', () => {
    expect(userRoom(ACME, 'x:user:y')).toBe('t.acme:user:x%3Auser%3Ay');
    const keys = realtimeKeys({ app: 'tropis', env: 'prod' });
    expect(keys.connections(ACME, 'a:b')).toBe(
      'tropis:prod:t.acme:realtime:connections:v1:a%3Ab',
    );
  });

  it('rejects an unbranded or invalid tenant', () => {
    expect(() => tenantRoom('a:b' as never)).toThrow();
  });

  it('prefixes channels with the keyspace app and env', () => {
    const keys = realtimeKeys({ app: 'tropis', env: 'prod' });
    expect(keys.feedChannel).toBe('tropis:prod:global:realtime:feed:v1');
    expect(keys.feed(ACME)).toBe('tropis:prod:t.acme:realtime:feed:v1');
  });
});

describe('FeedHub', () => {
  const entry = (id: string): FeedEntry => ({
    id,
    rooms: [tenantRoom(ACME)],
    event: '{"notification":{}}',
  });
  const history = () => {
    const port: jest.Mocked<FeedHistory> = {
      position: jest.fn().mockResolvedValue('5-0'),
      after: jest.fn().mockResolvedValue([]),
    };
    return port;
  };
  const rooms = [tenantRoom(ACME)];

  it('holds live entries back until a gap is filled, so none is skipped', async () => {
    // Arrange: a live entry arrives while the gap is still being read.
    const past = history();
    const hub = new FeedHub(past);
    const seen: string[] = [];
    await hub.subscribe(ACME, { rooms }, (m) => seen.push(m.id));
    let answer: (entries: FeedEntry[]) => void = () => undefined;
    past.after.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    // Act
    const caught = hub.catchUp();
    hub.dispatch(ACME, entry('8-0'));
    answer([entry('6-0'), entry('7-0')]);
    await caught;

    // Assert
    expect(past.after).toHaveBeenCalledWith(ACME, '5-0');
    expect(seen).toEqual(['6-0', '7-0', '8-0']);
  });

  it('tells clients to refetch when the gap cannot be read', async () => {
    const past = history();
    const hub = new FeedHub(past);
    const seen: string[] = [];
    await hub.subscribe(ACME, { rooms }, (m) => seen.push(m.data));
    past.after.mockRejectedValue(new Error('redis down'));

    await hub.catchUp();

    expect(seen).toEqual(['{"id":"5-0","resync":{}}']);
  });

  it('forgets a subscriber whose past could not be read', async () => {
    const past = history();
    past.position.mockRejectedValue(new Error('redis down'));
    const hub = new FeedHub(past);
    const deliver = jest.fn();
    await expect(hub.subscribe(ACME, { rooms }, deliver)).rejects.toThrow();

    hub.dispatch(ACME, entry('6-0'));
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('LocalRealtimeAdapter', () => {
  it('keeps a bounded past', async () => {
    const adapter = new LocalRealtimeAdapter();
    const { position } = await adapter.subscribe(
      ACME,
      { rooms: [] },
      () => undefined,
    );
    for (let i = 0; i <= FEED_HISTORY_LENGTH; i++) {
      await adapter.publishToTenant(ACME, {
        case: 'trackingBatch',
        value: { eventCount: i },
      });
    }
    expect(await adapter.after(ACME, position)).toBeNull();
  });
});

describeRealtimePort('local', () => {
  const adapter = new LocalRealtimeAdapter();
  return Promise.resolve({
    publisher: adapter,
    nodes: [adapter, adapter],
    teardown: () => adapter.close(),
  });
});

describePresencePort('local', () => {
  const adapter = new LocalPresenceAdapter();
  return Promise.resolve({
    nodes: [adapter],
    teardown: () => adapter.close(),
  });
});
