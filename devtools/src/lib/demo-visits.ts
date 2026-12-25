/**
 * Seven days of visits to the console for `make seed`, so the pages opened, the
 * visitors per day and the way to a sign-in have something to show at once.
 *
 * Sent to the address the tracker itself posts to: an event carries the time
 * it happened on the visitor's device, so one from last week is a normal one.
 * Everything follows from the day and the visit's number, ids and times too: a
 * second run sends the same events, which the backend counts once.
 */
import { createHash } from 'node:crypto';
import { TRACKING_EVENTS } from '@tropis/shared';

const DAYS = 7;
const DAY_MS = 24 * 3600_000;
const MINUTE_MS = 60_000;
/** The browsers of the demo; some come back on another day. */
const BROWSERS = 150;
/** What POST /api/v1/track takes at once. */
const MAX_BATCH = 100;

/** Where people go, the most visited first. */
const PAGES = [
  { to: '/analytics', label: 'Overview' },
  { to: '/users', label: 'Users' },
  { to: '/events', label: 'Events' },
  { to: '/points', label: 'Points' },
  { to: '/stack', label: 'System' },
];

export interface DemoEvent {
  eventId: string;
  eventName: string;
  anonymousId: string;
  userId?: string;
  sessionId: string;
  page: string;
  props: Record<string, unknown>;
  timestamp: number;
}

const digest = (name: string) => createHash('sha256').update(name).digest();

/** The same name gives the same number below `below`. */
const pick = (name: string, below: number) =>
  digest(name).readUInt32BE(0) % below;

/** The same name gives the same UUID (version 8: made our own way). */
function idOf(name: string): string {
  const b = digest(name).subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  return b
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/** One of PAGES; of two picks the more visited, so the first ones lead. */
const pageOf = (name: string) =>
  PAGES[
    Math.min(pick(`${name}:a`, PAGES.length), pick(`${name}:b`, PAGES.length))
  ];

/** The visits of the last seven days (UTC) that are over by `now`. */
export function demoVisits(userIds: string[], now = Date.now()): DemoEvent[] {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  return Array.from({ length: DAYS }, (_, ago) => today - ago * DAY_MS)
    .reverse()
    .flatMap((day) => {
      const date = new Date(day).toISOString().slice(0, 10);
      const visits = 14 + pick(`visits:${date}`, 10);
      return Array.from({ length: visits }, (_, n) =>
        visit(date, day, n, userIds),
      );
    })
    .filter((events) => events[events.length - 1].timestamp <= now)
    .flat();
}

function visit(
  date: string,
  day: number,
  n: number,
  userIds: string[],
): DemoEvent[] {
  const name = `demo-visit:${date}:${n}`;
  // Neighbours in the day are far apart in the list, so nobody comes twice.
  const browser = (pick(`browsers:${date}`, BROWSERS) + n * 7) % BROWSERS;
  // Half an hour before midnight at the latest: a visit stays in its day.
  let at = day + pick(`${name}:start`, 23 * 60 + 30) * MINUTE_MS;
  let page = pageOf(`${name}:landing`);
  let userId: string | undefined;
  const events: DemoEvent[] = [];
  const add = (eventName: string, props: Record<string, unknown>) => {
    events.push({
      eventId: idOf(`${name}:${events.length}`),
      eventName,
      anonymousId: idOf(`demo-browser:${browser}`),
      userId,
      sessionId: idOf(name),
      page: page.to,
      props,
      timestamp: at,
    });
    at += (10 + pick(`${name}:${events.length}:pause`, 80)) * 1000;
  };
  const open = (next: (typeof PAGES)[number]) => {
    add(TRACKING_EVENTS.NAV_CLICK.name, next);
    page = next;
    add(TRACKING_EVENTS.PAGE_VIEW.name, { path: page.to });
  };

  add(TRACKING_EVENTS.PAGE_VIEW.name, { path: page.to });
  // Of ten visits four end on the first page, and three get to a sign-in.
  const goesOn = pick(`${name}:goes-on`, 10);
  if (goesOn < 4) return events;
  open(pageOf(`${name}:second`));
  if (goesOn < 7) return events;
  userId = userIds.length ? userIds[browser % userIds.length] : undefined;
  add(TRACKING_EVENTS.USER_LOGIN.name, { mode: 'login' });
  open(pageOf(`${name}:third`));
  if (goesOn === 9) {
    page = PAGES[0];
    add(TRACKING_EVENTS.BUTTON_CLICK.name, {
      label: 'Page view',
      eventType: 'page_view',
    });
  }
  return events;
}

/** Posts them as the tracker does; throws what the server answered otherwise. */
export async function sendVisits(
  endpoint: string,
  tenantId: string,
  events: DemoEvent[],
): Promise<void> {
  for (let i = 0; i < events.length; i += MAX_BATCH) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': tenantId,
      },
      body: JSON.stringify({ events: events.slice(i, i + MAX_BATCH) }),
    });
    if (!res.ok) {
      throw new Error(
        `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`,
      );
    }
  }
}
