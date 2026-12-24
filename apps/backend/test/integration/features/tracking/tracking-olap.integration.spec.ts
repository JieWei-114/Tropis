/**
 * The tracking insights SQL against ClickHouse built from
 * features/tracking/migrations/clickhouse: duplicates count once, the recent read
 * widens past its first day only when that day is empty, and the funnel
 * counts every step from one scan.
 */
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createClient, type ClickHouseClient } from '@clickhouse/client';
import { toTenantId } from '../../../../src/kernel/keyspace';
import { ClickHouseOlapDriver } from '../../../../src/infrastructure/olap/adapters/clickhouse/clickhouse-olap.driver';
import { OlapClient } from '../../../../src/infrastructure/olap/olap.client';
import { TrackingRepository } from '../../../../src/features/tracking/repositories/tracking.repository';
import type { ITrackingRow } from '../../../../src/features/tracking/interfaces/tracking.interface';
import { describeWithDocker } from '../../../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../../../support/containers';

jest.setTimeout(240_000);

const PASSWORD = 'tracking';
const INIT = join(
  __dirname,
  '../../../../src/features/tracking/migrations/clickhouse/0000-tracking-tables.sql',
);
const DAY = 86_400_000;

describeWithDocker('Tracking OLAP')('Tracking OLAP reads', () => {
  let container: StartedContainer;
  let ch: ClickHouseClient;
  let repo: TrackingRepository;
  const acme = toTenantId('acme');
  const globex = toTenantId('globex');

  const row = (
    eventName: string,
    anonymousId: string,
    timestamp: number,
    eventId = randomUUID(),
  ): ITrackingRow => ({
    event_id: eventId,
    event_name: eventName,
    anonymous_id: anonymousId,
    user_id: '',
    session_id: 's1',
    page: '/home',
    referrer: '',
    user_agent: 'ua',
    screen: '1x1',
    props: '{}',
    timestamp,
  });

  beforeAll(async () => {
    container = startContainer({
      image: 'clickhouse/clickhouse-server:24',
      label: 'clickhouse-tracking',
      ports: [8123],
      env: { CLICKHOUSE_PASSWORD: PASSWORD },
    });
    ch = createClient({
      url: `http://${container.host}:${container.port(8123)}`,
      username: 'default',
      password: PASSWORD,
    });
    await readyOrStop(container, () =>
      waitUntil(
        'clickhouse',
        async () => {
          await ch.command({ query: 'SELECT 1' });
          return true;
        },
        120_000,
        container,
      ),
    );
    execFileSync(
      'docker',
      [
        'exec',
        '-i',
        container.name,
        'clickhouse-client',
        '--password',
        PASSWORD,
        '--multiquery',
      ],
      { input: readFileSync(INIT) },
    );
    repo = new TrackingRepository(
      new OlapClient(new ClickHouseOlapDriver({} as never, ch)),
    );

    const now = Date.now();
    const dup = randomUUID();
    await repo.insertEvents(acme, [
      // a1 completes the funnel, a2 stops after the click, a3 only views
      row('page.view', 'a1', now - 3 * 60_000, dup),
      row('page.view', 'a1', now - 3 * 60_000, dup),
      row('nav.click', 'a1', now - 2 * 60_000),
      row('user.login', 'a1', now - 60_000),
      row('page.view', 'a2', now - 5 * 60_000),
      row('nav.click', 'a2', now - 4 * 60_000),
      row('page.view', 'a3', now - 60_000),
    ]);
    await repo.insertEvents(globex, [row('page.view', 'g1', now - 3 * DAY)]);
  });

  afterAll(async () => {
    await ch?.close();
    await container?.stop();
  });

  it('counts each funnel step from one scan, each visitor once', async () => {
    expect(await repo.getFunnel(7, acme)).toEqual([
      { step: 'page.view', users: 3 },
      { step: 'nav.click', users: 2 },
      { step: 'user.login', users: 1 },
    ]);
  });

  it('reads the recent events of the last day, newest first, duplicates once', async () => {
    const recent = await repo.getRecent(7, acme);
    expect(recent).toHaveLength(6);
    expect(recent.map((e) => e.timestamp)).toEqual(
      [...recent.map((e) => e.timestamp)].sort((a, b) => b - a),
    );
  });

  it('widens the recent read to the window when the last day is empty', async () => {
    expect(await repo.getRecent(1, globex)).toEqual([]);
    expect(await repo.getRecent(7, globex)).toHaveLength(1);
  });

  it('counts events by name with duplicates once', async () => {
    expect(await repo.getEventsByName(7, acme)).toEqual(
      expect.arrayContaining([{ eventName: 'page.view', count: 3 }]),
    );
  });

  // Reproduces the gap: each answer has an id of its own, so every one of them
  // was one more visitor of the day.
  it('counts no visitor for a poll answer', async () => {
    const site = toTenantId('site');
    const now = Date.now();
    await repo.insertEvents(site, [
      row('page.view', 'visitor', now),
      row('poll.answer', randomUUID(), now),
      row('poll.answer', randomUUID(), now),
    ]);
    const days = await repo.getDailyUniques(7, site);
    expect(days.map(({ uniques }) => uniques)).toEqual([1]);
  });

  // Reproduces A-165: nothing ever deleted these rows. Last: it changes them.
  it('erases a user, and the browsers only they used while signed out', async () => {
    const T = toTenantId('erasure');
    const as = (userId: string, browser: string) => ({
      ...row('page.view', browser, Date.now()),
      user_id: userId,
    });
    const rows = [
      as('u1', 'laptop'),
      as('', 'laptop'), // before signing in
      as('u2', 'laptop'), // someone else on the same browser
      as('', 'phone'), // a browser u1 never used
      as('u1', ''), // no browser id: must not take every such row along
      as('', ''),
    ];
    await repo.insertEvents(T, rows);
    await repo.insertEvents(globex, [as('u1', 'laptop')]);

    await repo.eraseUser(T, 'u1');

    const left = async (tenant: string) => {
      const result = await ch.query({
        query: `SELECT user_id, anonymous_id FROM logs.user_behavior_v2
                WHERE tenant_id = {t:String} AND (user_id != '' OR {t:String} = 'erasure')
                ORDER BY user_id, anonymous_id`,
        query_params: { t: tenant },
        format: 'JSONEachRow',
      });
      return result.json();
    };
    expect(await left('erasure')).toEqual([
      { user_id: '', anonymous_id: '' },
      { user_id: '', anonymous_id: 'phone' },
      { user_id: 'u2', anonymous_id: 'laptop' },
    ]);
    expect(await left('globex')).toEqual([
      { user_id: 'u1', anonymous_id: 'laptop' },
    ]);
  });
});
