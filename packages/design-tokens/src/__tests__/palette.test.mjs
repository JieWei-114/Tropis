import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * Guards the palette's readability.
 *
 * Contrast is a property of the token VALUES, so it is invisible to component
 * tests and to the eye of whoever picks a colour: only reading the tokens and
 * doing the arithmetic can prove the palette is readable.
 */

const read = (file) =>
  readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

/** Tokens that paint TEXT. `--primary` is deliberately absent: at 3.62:1 on
 *  cream it is a fill and border colour. */
const TEXT = [
  'foreground',
  'heading',
  'body',
  'soft',
  'muted',
  'faint',
  'primary-soft',
  'success',
  'warning',
  'danger',
];
/** Every surface a text token can sit on. */
const GROUNDS = ['background', 'card', 'surface', 'raised'];
/** WCAG 2.1 AA for normal-size text. */
const AA = 4.5;

/** The declarations of one rule, name to value. */
function declarations(css, selector) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const start = source.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} is there`);
  const body = source.slice(
    source.indexOf('{', start) + 1,
    source.indexOf('}', start),
  );
  return Object.fromEntries(
    body
      .split(';')
      .map((d) => d.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map((d) => [
        d.slice(0, d.indexOf(':')).replace(/^--/, ''),
        d.slice(d.indexOf(':') + 1).trim(),
      ]),
  );
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const tokens = read('tokens.css');
const light = declarations(tokens, ':root');
const dark = declarations(tokens, '.dark');

for (const [theme, t] of Object.entries({ light, dark })) {
  describe(`${theme} palette`, () => {
    for (const token of TEXT) {
      it(`--${token} clears AA on every ground`, () => {
        for (const ground of GROUNDS) {
          const ratio = contrast(t[token], t[ground]);
          assert.ok(
            ratio >= AA,
            `--${token} on --${ground} is ${ratio.toFixed(2)}:1`,
          );
        }
      });
    }

    for (const fill of ['primary-soft', 'danger']) {
      it(`a solid button (--input on --${fill}) clears AA`, () => {
        assert.ok(contrast(t.input, t[fill]) >= AA);
      });
    }

    it('keeps the de-emphasis ramp ordered', () => {
      const ramp = ['heading', 'body', 'soft', 'muted', 'faint'].map((name) =>
        contrast(t[name], t.background),
      );
      assert.deepEqual(
        ramp,
        [...ramp].sort((a, b) => b - a),
      );
      assert.equal(new Set(ramp).size, ramp.length);
    });
  });
}

it('both themes define the same tokens', () => {
  assert.deepEqual(Object.keys(dark).sort(), Object.keys(light).sort());
});

it('the system dark theme is the .dark theme', () => {
  assert.deepEqual(
    declarations(read('system-dark.css'), ':root:not(.light)'),
    dark,
  );
});
