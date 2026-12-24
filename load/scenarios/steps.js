// How far does one instance go? Raises the rate step by step and prints, for
// each, what it answered, how fast, and how far the outbox relay fell behind.
// After CALL=event it waits until ClickHouse has every event that was recorded,
// and fails when some never get there.
//
//   CALL=event   records an analytics event: a transaction, then the relay
//   CALL=read    asks who is signed in: what every signed-in request costs
//   RATES        calls per second of each step
//   STEP_S       seconds per step
//
// The rate limits have to be out of the way, so start the backend with
// RATE_LIMIT_DEFAULT and RATE_LIMIT_TENANT at 10000000 (load/README.md).
import http from 'k6/http';
import { sleep } from 'k6';
import { Gauge, Trend } from 'k6/metrics';

const RPC_URL = __ENV.RPC_URL || 'http://localhost:50051';
const BASE_URL = __ENV.BASE_URL || 'http://localhost:3100';
const OPS_URL = __ENV.OPS_URL || 'http://localhost:9464';
// Where the relay runs, when the roles run apart as they do in production.
const RELAY_OPS_URL = __ENV.RELAY_OPS_URL || OPS_URL;
const TENANT_ID = __ENV.TENANT_ID || 'dev';
const RATES = (__ENV.RATES || '50,100,200,400').split(',').map(Number);
const STEP_S = Number(__ENV.STEP_S || 15);

const CALLS = {
  event: [
    'tropis.analytics.v1.AnalyticsService/CreateEvent',
    { eventType: 'api_call', userId: 'load', metadata: '{"source":"k6"}' },
  ],
  read: ['tropis.auth.v1.AuthService/GetCurrentUser', {}],
};
const CALL = __ENV.CALL || 'event';
const [method, body] = CALLS[CALL];
const ARRIVE_WITHIN_S = 300;

const behind = new Trend('relay_behind');
const recorded = new Gauge('events_recorded');
const missing = new Gauge('events_missing');
const late = new Gauge('events_late');
const drained = new Gauge('drain_seconds');

const scenarios = {};
const thresholds = {};
RATES.forEach((rate, i) => {
  scenarios[`at_${rate}`] = {
    executor: 'constant-arrival-rate',
    rate,
    duration: `${STEP_S}s`,
    startTime: `${i * STEP_S}s`,
    preAllocatedVUs: Math.min(rate, 200),
    maxVUs: 400,
    exec: 'call',
  };
  scenarios[`end_${rate}`] = {
    executor: 'per-vu-iterations',
    startTime: `${(i + 1) * STEP_S - 1}s`,
    exec: 'readRelay',
    env: { RATE: String(rate) },
  };
  // k6 sums up a part of a metric only where a threshold names it.
  thresholds[`http_req_duration{scenario:at_${rate}}`] = ['max>=0'];
  thresholds[`http_reqs{scenario:at_${rate}}`] = ['count>=0'];
  thresholds[`http_req_failed{scenario:at_${rate}}`] = ['rate>=0'];
  thresholds[`relay_behind{rate:${rate}}`] = ['max>=0'];
});

if (CALL === 'event') thresholds.events_missing = ['value==0'];

export const options = {
  scenarios,
  teardownTimeout: `${ARRIVE_WITHIN_S + 30}s`,
  thresholds,
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

function total(url, name) {
  const { body: text } = http.get(`${url}/metrics`);
  return Number((text.match(new RegExp(`^${name} (\\S+)`, 'm')) || [])[1] || 0);
}

/** Events recorded since the backend started. */
const eventsRecorded = () =>
  total(
    OPS_URL,
    'tropis_rpc_server_requests_total\\{service="tropis.analytics.v1.AnalyticsService",method="CreateEvent",code="ok"\\}',
  );

/** Of those, the ones not yet published. */
const relayBehind = () =>
  eventsRecorded() - total(RELAY_OPS_URL, 'tropis_outbox_published_total');

const rpc = (name, message, token) =>
  http.post(`${RPC_URL}/${name}`, JSON.stringify(message), {
    headers: {
      'Content-Type': 'application/json',
      'X-Tenant-ID': TENANT_ID,
      Authorization: `Bearer ${token}`,
    },
  });

/** Events of this kind in ClickHouse since `minute`, each counted once. */
function eventsArrived(token, minute) {
  const minutes = Math.ceil((Date.now() - minute) / 60000) + 1;
  const res = rpc(
    'tropis.analytics.v1.AnalyticsService/GetMinutelyStats',
    { minutes },
    token,
  );
  if (res.status !== 200) throw new Error(`stats: ${res.status} ${res.body}`);
  return (res.json('stats') || [])
    .filter(
      (s) =>
        s.eventType === body.eventType &&
        Date.parse(s.windowStartTime) >= minute,
    )
    .reduce((sum, s) => sum + Number(s.count), 0);
}

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({
      email: __ENV.LOGIN_EMAIL || 'admin@example.com',
      password: __ENV.LOGIN_PASSWORD || 'Password123!',
    }),
    {
      headers: { 'Content-Type': 'application/json', 'X-Tenant-ID': TENANT_ID },
    },
  );
  if (res.status !== 200) throw new Error(`login: ${res.status} ${res.body}`);
  // Other events pass the relay too, so only the change says something.
  const token = res.json('accessToken');
  const minute = Math.floor(Date.now() / 60000) * 60000;
  return {
    token,
    before: relayBehind(),
    ...(CALL === 'event' && {
      minute,
      recordedBefore: eventsRecorded(),
      arrivedBefore: eventsArrived(token, minute),
    }),
  };
}

export const call = ({ token }) => rpc(method, body, token);

/** Waits for what was recorded to be in ClickHouse, and says how long it took. */
export function teardown({ token, minute, recordedBefore, arrivedBefore }) {
  if (CALL !== 'event') return;
  const sent = eventsRecorded() - recordedBefore;
  const left = () => sent - (eventsArrived(token, minute) - arrivedBefore);
  const from = Date.now();
  const atStart = left();
  let now = atStart;
  while (now > 0 && Date.now() - from < ARRIVE_WITHIN_S * 1000) {
    sleep(0.2);
    now = left();
  }
  recorded.add(sent);
  late.add(Math.max(atStart, 0));
  missing.add(Math.max(now, 0));
  drained.add((Date.now() - from) / 1000);
}

export function readRelay({ before }) {
  // Below zero when it caught up, or published something else's events.
  behind.add(Math.max(relayBehind() - before, 0), { rate: __ENV.RATE });
}

export function handleSummary({ metrics }) {
  const row = (cells) => cells.map((c) => String(c).padStart(10)).join('');
  const lines = [
    row([
      'asked/s',
      'done/s',
      'failed',
      'p50 ms',
      'p95 ms',
      'p99 ms',
      'behind',
    ]),
  ];
  for (const rate of RATES) {
    const of = (name) => metrics[`${name}{scenario:at_${rate}}`].values;
    const time = of('http_req_duration');
    lines.push(
      row([
        rate,
        Math.round(of('http_reqs').count / STEP_S),
        `${(of('http_req_failed').rate * 100).toFixed(1)}%`,
        time.med.toFixed(1),
        time['p(95)'].toFixed(1),
        time['p(99)'].toFixed(1),
        metrics[`relay_behind{rate:${rate}}`].values.max,
      ]),
    );
  }
  if (metrics.events_recorded) {
    const value = (name) => metrics[name].values.value;
    const seconds = value('drain_seconds');
    const cameIn = value('events_late') - value('events_missing');
    lines.push(
      '',
      `${value('events_recorded')} events recorded, ${value('events_missing')} not in ClickHouse.`,
      `When the calls ended ${value('events_late')} were still on their way; they took ${seconds.toFixed(1)} s` +
        (seconds > 1 ? ` (${Math.round(cameIn / seconds)} a second).` : '.'),
    );
  }
  return { stdout: `\n${lines.join('\n')}\n` };
}
