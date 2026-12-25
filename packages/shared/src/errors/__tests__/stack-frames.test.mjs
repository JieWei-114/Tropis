import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { stackFrames } = require('../../../dist/index.js');

test('keeps the frames of a stack, without the message and the queries', () => {
  const chrome =
    'Error: token=secret\n  second line\n    at f (https://x.test/a.js?t=secret:1:2)\n    at g (https://x.test/b.js:3:4)';
  const firefox = 'f@https://x.test/a.js:1:2\n@https://x.test/b.js:3:4';

  assert.equal(
    stackFrames(chrome),
    'at f (https://x.test/a.js:1:2)\nat g (https://x.test/b.js:3:4)',
  );
  assert.equal(stackFrames(firefox), firefox);
  assert.equal(stackFrames(undefined), '');
});
