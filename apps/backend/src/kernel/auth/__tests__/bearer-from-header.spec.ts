import { bearerFromHeader } from '../token-verifier.port';

describe('bearerFromHeader', () => {
  it.each([
    ['Bearer abc.def', 'abc.def'],
    ['bearer abc', 'abc'],
    ['  Bearer \t abc  ', 'abc'],
    ['Bearer', undefined],
    ['Bearer   ', undefined],
    ['Bearerabc', undefined],
    ['Basic abc', undefined],
    ['', undefined],
    [null, undefined],
    [undefined, undefined],
  ])('reads %p as %p', (header, token) => {
    expect(bearerFromHeader(header)).toBe(token);
  });

  // The header is read before any authentication, so its cost must not grow
  // faster than its length: `\s+(.+)$` retried every split of the blanks.
  it('reads a long crafted header in linear time', () => {
    const crafted = `Bearer${' '.repeat(200_000)}a\nb`;
    const start = performance.now();
    bearerFromHeader(crafted);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
