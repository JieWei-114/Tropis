// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import CacheHandler, { policyFor } from '../cache-handler.mjs';

const hash = (code: string) =>
  `'sha256-${createHash('sha256').update(code).digest('base64')}'`;

describe('cache handler', () => {
  it('allows the inline scripts of the page and no other', () => {
    const policy = policyFor(
      '<script src="/a.js" async=""></script><script>one()</script>' +
        '<script id="x">two("<b>")</script>',
    );
    const [, sources] = /script-src ([^;]+)/.exec(policy)!;
    expect(sources).toBe(`'self' ${hash('one()')} ${hash('two("<b>")')}`);
  });

  it('puts the policy on the page as it is stored', async () => {
    const headers: Record<string, string> = {};
    const page = { kind: 'APP_PAGE', html: '<script>one()</script>', headers };
    await new CacheHandler().set('/en', page);

    // The object Next is about to answer with, not only the kept one.
    expect(headers['content-security-policy']).toContain(hash('one()'));
    expect((await new CacheHandler().get('/en'))?.value).toBe(page);
  });

  it('forgets what was not asked for longest once it is full', async () => {
    const cache = new CacheHandler();
    await cache.set('first', { kind: 'FETCH' });
    await cache.set('second', { kind: 'FETCH' });
    for (let i = 0; i < 198; i++) await cache.set(`f${i}`, { kind: 'FETCH' });
    await cache.get('first');
    await cache.set('one more', { kind: 'FETCH' });

    expect(await cache.get('first')).not.toBeNull();
    expect(await cache.get('second')).toBeNull();
  });
});
