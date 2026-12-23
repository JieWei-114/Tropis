import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(join(__dirname, '../..', path), 'utf8');

/**
 * The browser's chrome and the splash screen are painted before any CSS, so
 * three places name the page background as a literal. A palette change has to
 * reach them too.
 */
describe('the literal copies of --background', () => {
  const css = read('../../../packages/design-tokens/src/tokens.css');
  const [light, dark] = [
    ...css.matchAll(/--background:\s*(#[0-9a-f]{6})/g),
  ].map((m) => m[1]);

  it.each(['index.html', 'src/app/ThemeProvider.tsx'])(
    '%s has both themes',
    (file) => {
      expect(read(file)).toContain(`'${light}'`);
      expect(read(file)).toContain(`'${dark}'`);
    },
  );

  it('the PWA manifest has the light one', () => {
    const config = read('vite.config.ts');
    expect(config).toContain(`theme_color: '${light}'`);
    expect(config).toContain(`background_color: '${light}'`);
  });
});
