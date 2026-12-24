// How far does one instance go? Raises the rate step by step and prints, for
// each, what it answered, how fast, and how far the outbox relay fell behind.
//
//   CALL=event   records an analytics event: a transaction, then the relay
//   CALL=read    asks who is signed in: what every signed-in request costs
//   RATES        calls per second of each step
//   STEP_S       seconds per step
//
// The rate limits have to be out of the way, so start the backend with
// RATE_LIMIT_DEFAULT and RATE_LIMIT_TENANT at 10000000 (load/README.md).
import http from 'k6/http';
import { Trend } from 'k6/metrics';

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
const [method, body] = CALLS[__ENV.CALL || 'event'];

const behind = new Trend('relay_behind');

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

export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

/** Events recorded and not yet published, since the backend started. */
function relayBehind() {
  const total = (url, name) => {
    const { body: text } = http.get(`${url}/metrics`);
    return Number(
      (text.match(new RegExp(`^${name} (\\S+)`, 'm')) || [])[1] || 0,
    );
  };
  return (
    total(
      OPS_URL,
      'tropis_rpc_server_requests_total\\{service="tropis.analytics.v1.AnalyticsService",method="CreateEvent",code="ok"\\}',
    ) - total(RELAY_OPS_URL, 'tropis_outbox_published_total')
  );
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
  return { token: res.json('accessToken'), before: relayBehind() };
}

export function call({ token }) {
  http.post(`${RPC_URL}/${method}`, JSON.stringify(body), {
    headers: {
      'Content-Type': 'application/json',
      'X-Tenant-ID': TENANT_ID,
      Authorization: `Bearer ${token}`,
    },
  });
}

export function readRelay({ before }) {
  behind.add(relayBehind() - before, { rate: __ENV.RATE });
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
  return { stdout: `\n${lines.join('\n')}\n` };
}
