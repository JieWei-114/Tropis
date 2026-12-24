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
import { fileURLToPath } from 'node:url';
import { policyFor } from '../cache-handler.mjs';

const PORT = 4099;
const SITE = 'https://site.example';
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
      assert.match(html, /<title>[^<]+ · Tropis<\/title>/, which);
      // From the environment, not from the build.
      assert(html.includes(`rel="canonical" href="${SITE}`), which);
    }
  }

  for (const [path, status] of [
    ['/status', 200],
    ['/zh/nope', 404],
    ['/foo.html', 404],
    ['/zh/foo.html', 404],
  ]) {
    const answer = await get(path);
    const html = await answer.text();
    assert.equal(answer.status, status, path);
    const nonce = /'nonce-([^']+)'/.exec(policyOf(answer))?.[1];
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

  const start = Date.now();
  server.kill('SIGTERM');
  await once(server, 'exit');
  assert(Date.now() - start < 5_000, 'the server took too long to stop');
  console.log(
    'served pages: policies, addresses and stop are as they should be',
  );
} finally {
  server.kill('SIGKILL');
}
