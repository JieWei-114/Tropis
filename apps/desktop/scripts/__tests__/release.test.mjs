import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { securityOverlay, updaterOverlay } from '../build-config.mjs';
import { manifest, TARGETS } from '../updates-manifest.mjs';

const built = (targets) => {
  const dir = mkdtempSync(join(tmpdir(), 'updates-'));
  for (const target of targets) {
    const file = join(dir, `Tropis_1.2.3${TARGETS[target]}`);
    writeFileSync(file, 'archive');
    writeFileSync(`${file}.sig`, 'signed\n');
  }
  return dir;
};
const ALL = Object.keys(TARGETS);
const URL = 'https://example.com/v1.2.3';

test('names each platform, with its signature and where to get it', () => {
  const { version, platforms } = manifest('1.2.3', built(ALL), URL);
  assert.equal(version, '1.2.3');
  assert.deepEqual(Object.keys(platforms).sort(), [...ALL].sort());
  assert.deepEqual(platforms['linux-x86_64'], {
    signature: 'signed',
    url: `${URL}/Tropis_1.2.3_linux-x86_64.AppImage`,
  });
  // Else a .deb app is offered the AppImage, which it cannot install.
  assert.equal(
    platforms['linux-x86_64-deb'].url,
    `${URL}/Tropis_1.2.3_linux-x86_64.deb`,
  );
});

test('refuses a release that leaves a platform behind', () => {
  assert.throws(
    () => manifest('1.2.3', built(ALL.slice(1)), URL),
    /no signed archive for darwin-aarch64/,
  );
  assert.throws(() => manifest('v1.2.3', built(ALL), URL), /not a version/);
});

test('refuses to take back a newer version', () => {
  const run = (announced) =>
    manifest('1.10.0', built(ALL), URL, { version: announced });
  assert.throws(() => run('1.10.1'), /1\.10\.1 is already announced/);
  assert.equal(run('1.9.0').version, '1.10.0');
  assert.equal(run('1.10.0').version, '1.10.0');
});

// On Windows, and with a space in the path, the script took itself for a
// module and wrote nothing.
test('runs from a folder whose path a URL writes differently', () => {
  const dir = join(
    realpathSync(mkdtempSync(join(tmpdir(), 'updates-'))),
    'a folder',
  );
  mkdirSync(dir);
  const script = join(dir, 'updates-manifest.mjs');
  cpSync(
    fileURLToPath(
      new globalThis.URL('../updates-manifest.mjs', import.meta.url),
    ),
    script,
  );
  const { stdout } = spawnSync(
    process.execPath,
    [script, '1.2.3', built(ALL), URL],
    { encoding: 'utf8' },
  );
  assert.equal(JSON.parse(stdout).version, '1.2.3');
});

test('a build looks for updates only when it knows whose to trust', () => {
  assert.deepEqual(updaterOverlay({}), {});
  const { plugins } = updaterOverlay({ TROPIS_UPDATER_PUBKEY: 'key' });
  assert.equal(plugins.updater.pubkey, 'key');
});

const ENDPOINTS = {
  VITE_API_BASE_URL: 'https://api.example.com',
  VITE_RPC_URL: 'https://rpc.example.com',
  VITE_ADMIN_RPC_URL: 'https://admin.example.com',
  VITE_WS_URL: 'https://api.example.com',
};
const securityOf = (env) =>
  securityOverlay({ 'script-src': "'self'" }, { ...ENDPOINTS, ...env }).app
    .security;

// With the key set and the policy as it was, nobody could sign up.
test('lets the human check load only in a build that has one', () => {
  const on = securityOf({ VITE_TURNSTILE_SITE_KEY: 'key' }).csp;
  for (const directive of ['script-src', 'frame-src']) {
    assert.equal(on[directive], "'self' https://challenges.cloudflare.com");
  }
  const off = securityOf({ VITE_TURNSTILE_SITE_KEY: '' }).csp;
  assert.equal(off['script-src'], "'self'");
  assert.equal(off['frame-src'], undefined);
});

// The plugin that takes over the click was refused, so "Open" did nothing.
test('lets the page open the tool addresses of its build, and no other', () => {
  const [own, tools] = securityOf({
    VITE_TOOL_URLS: 'grafana=https://g.example.com, jaeger=http://j.test/a?b=1',
  }).capabilities;
  assert.equal(own, 'default');
  assert.deepEqual(tools.permissions, [
    {
      identifier: 'opener:allow-open-url',
      allow: [
        { url: 'https://g.example.com/' },
        { url: 'http://j.test/a[?]b=1' },
      ],
    },
  ]);
  assert.deepEqual(securityOf({}).capabilities, []);
  assert.throws(
    () => securityOf({ VITE_TOOL_URLS: 'x=file:///etc/passwd' }),
    /not a web address/,
  );
});
