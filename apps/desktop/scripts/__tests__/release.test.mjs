import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { updaterOverlay } from '../build-config.mjs';
import { manifest, TARGETS } from '../updates-manifest.mjs';

const built = (targets) => {
  const dir = mkdtempSync(join(tmpdir(), 'updates-'));
  for (const target of targets) {
    writeFileSync(join(dir, `Tropis_1.2.3_${target}.tar.gz`), 'archive');
    writeFileSync(join(dir, `Tropis_1.2.3_${target}.tar.gz.sig`), 'signed\n');
  }
  return dir;
};
const URL = 'https://example.com/v1.2.3';

test('names each platform, with its signature and where to get it', () => {
  const { version, platforms } = manifest('1.2.3', built(TARGETS), URL);
  assert.equal(version, '1.2.3');
  assert.deepEqual(Object.keys(platforms).sort(), [...TARGETS].sort());
  assert.deepEqual(platforms['linux-x86_64'], {
    signature: 'signed',
    url: `${URL}/Tropis_1.2.3_linux-x86_64.tar.gz`,
  });
});

test('refuses a release that leaves a platform behind', () => {
  assert.throws(
    () => manifest('1.2.3', built(TARGETS.slice(1)), URL),
    /no signed archive for darwin-aarch64/,
  );
  assert.throws(() => manifest('v1.2.3', built(TARGETS), URL), /not a version/);
});

test('a build looks for updates only when it knows whose to trust', () => {
  assert.deepEqual(updaterOverlay({}), {});
  const { plugins } = updaterOverlay({ TROPIS_UPDATER_PUBKEY: 'key' });
  assert.equal(plugins.updater.pubkey, 'key');
});
