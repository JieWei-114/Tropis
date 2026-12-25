// Tests check-licenses.mjs: `node --test .github/scripts/check-licenses.test.mjs`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { problems } from './check-licenses.mjs';

const refused = (license, name = 'some-package') =>
  problems({ [license]: [{ name, versions: ['1.0.0'] }] }).length === 1;

test('copyleft is refused however it is written', () => {
  for (const license of [
    'GPL-3.0',
    'GPL-3.0-only',
    'AGPL-3.0-or-later',
    'LGPL-3.0-or-later',
    'Unknown',
    'SEE LICENSE IN LICENSE.md',
  ])
    assert.ok(refused(license), license);
});

test('OR needs one licence we accept, AND needs all', () => {
  assert.ok(!refused('(MIT OR AGPL-3.0-only)'));
  assert.ok(!refused('Public Domain OR MIT'));
  assert.ok(!refused('MIT AND (GPL-2.0-only OR ISC)'));
  assert.ok(refused('MIT AND AGPL-3.0-only'));
  assert.ok(refused('MIT AND (GPL-2.0-only OR AGPL-3.0-only)'));
  // AND first: MIT alone is enough here, and is not in the second.
  assert.ok(!refused('MIT OR ISC AND GPL-3.0-only'));
  assert.ok(refused('GPL-3.0-only OR ISC AND AGPL-3.0-only'));
  assert.ok(refused('MIT OR ISC)'));
  assert.ok(refused('(MIT'));
});

test('an exception is for its package and its licence only', () => {
  const libvips = '@img/sharp-libvips-linux-x64';
  assert.ok(!refused('LGPL-3.0-or-later', libvips));
  assert.ok(
    !refused('Apache-2.0 AND LGPL-3.0-or-later', '@img/sharp-win32-x64'),
  );
  assert.ok(refused('AGPL-3.0-only', libvips));
});
