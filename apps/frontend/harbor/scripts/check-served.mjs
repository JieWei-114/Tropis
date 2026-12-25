/**
 * Starts the built site (`pnpm build` first) and looks at what it really
 * answers. How a kept page gets its policy leans on how Next stores and sends
 * pages, which an upgrade can change without any unit test noticing: the
 * pages would still look right and their scripts would be blocked, or run
 * without a policy.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { policyFor } from '../cache-handler.mjs';

const PORT = 4099;
// Of this process too: `policyFor` below reads it, as in the server.
process.env.OTLP_BROWSER_URL = 'https://otlp.example/otlp';
const SITE = 'https://site.example';

// The backend and the collector in one: what the site asks, and its traces.
const traceparents = [];
const spans = [];
const others = createServer(async (request, response) => {
  const { url, headers } = request;
  let body = '';
  for await (const chunk of request) body += chunk;
  if (url === '/v1/traces') {
    for (const { resource, scopeSpans } of JSON.parse(body).resourceSpans) {
      for (const scope of scopeSpans) {
        for (const span of scope.spans) spans.push({ ...span, resource });
      }
    }
  } else {
    traceparents.push(headers.traceparent);
  }
  response.end('{}');
}).listen(0, '127.0.0.1');
await once(others, 'listening');
const OTHERS = `http://127.0.0.1:${others.address().port}`;

const server = spawn(
  process.execPath,
  [
    fileURLToPath(
      new URL(
        '../.next/standalone/apps/frontend/harbor/server.js',
        import.meta.url,
      ),
    ),
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOSTNAME: '0.0.0.0',
      PORT: String(PORT),
      SITE_URL: SITE,
      CONSOLE_URL: 'https://console.example',
      // Nothing listens there: the list of releases stays unread.
      RELEASES_URL: 'http://127.0.0.1:9/releases',
      BACKEND_URL: OTHERS,
      OTEL_EXPORTER_OTLP_ENDPOINT: OTHERS,
    },
  },
);

const get = (path, init) =>
  fetch(`http://127.0.0.1:${PORT}${path}`, { redirect: 'manual', ...init });
const policyOf = (answer) => answer.headers.get('content-security-policy');

try {
  for (let i = 0; ; i++) {
    if (await get('/api/livez').catch(() => null)) break;
    assert(i < 50, 'the server did not start');
    await new Promise((r) => setTimeout(r, 200));
  }

  for (const path of ['/', '/zh', '/pricing', '/zh/pricing', '/changelog']) {
    for (const cache of ['MISS', 'HIT']) {
      const answer = await get(path);
      const html = await answer.text();
      const which = `${path} (${cache})`;
      assert.equal(answer.status, 200, which);
      assert.equal(answer.headers.get('x-nextjs-cache'), cache, which);
      assert.match(html, /<script>/i, `${which}: no inline script to allow`);
      assert.equal(policyOf(answer), policyFor(html), which);
      assert(policyOf(answer).includes(' https://otlp.example;'), which);
      assert.match(html, /<title>[^<]+ · Tropis<\/title>/, which);
      // From the environment, not from the build.
      assert(html.includes(`rel="canonical" href="${SITE}`), which);
    }
  }

  for (const [path, status] of [
    ['/status?email=alice@example.com', 200],
    ['/zh/nope', 404],
    ['/foo.html', 404],
    ['/zh/foo.html', 404],
  ]) {
    const answer = await get(path);
    const html = await answer.text();
    assert.equal(answer.status, status, path);
    const nonce = /'nonce-([^']+)'/.exec(policyOf(answer))?.[1];
    // Both kinds of page may report to the collector, and to nobody else.
    assert.match(
      policyOf(answer),
      /connect-src 'self' https:\/\/otlp\.example;/,
      path,
    );
    assert(nonce, `${path}: no nonce in the policy`);
    const inline = html.match(/<script(?![^>]*\ssrc=)[^>]*>/gi) ?? [];
    assert(inline.length > 0, path);
    for (const tag of inline) assert(tag.includes(`nonce="${nonce}"`), tag);
    assert.match(html, /<h1>/, `${path}: empty without JavaScript`);
    // Next has a title of its own for a 404 (app/[locale]/not-found.tsx).
    assert.match(html, /<title>[^<]+ · Tropis<\/title>/, path);
  }

  for (const path of [
    '/favicon.ico',
    '/icon.svg',
    '/robots.txt',
    '/sitemap.xml',
  ]) {
    assert.equal((await get(path)).status, 200, path);
  }

  // /status asked the backend within the trace of its visit, and the collector
  // got that trace, with no more of the address than its page.
  const [, traceId] = traceparents[0].split('-');
  const ofVisit = () => spans.filter((span) => span.traceId === traceId);
  for (let i = 0; ofVisit().length === 0; i++) {
    assert(i < 50, 'the trace the backend was given never arrived');
    await new Promise((r) => setTimeout(r, 200));
  }
  assert(
    ofVisit()[0].resource.attributes.some(
      ({ value }) => value.stringValue === 'tropis-harbor',
    ),
  );
  assert(!JSON.stringify(spans).includes('alice'), 'a query was traced');

  const start = Date.now();
  server.kill('SIGTERM');
  await once(server, 'exit');
  assert(Date.now() - start < 5_000, 'the server took too long to stop');
  console.log(
    'served pages: policies, addresses, traces and stop are as they should be',
  );
} finally {
  server.kill('SIGKILL');
  others.close();
}
