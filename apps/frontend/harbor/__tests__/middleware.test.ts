// @vitest-environment node
import { readdirSync } from 'node:fs';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config.mjs';
import { config, middleware } from '../middleware';

const ask = (
  path: string,
  init?: ConstructorParameters<typeof NextRequest>[1],
) => middleware(new NextRequest(`https://tropis.example${path}`, init));
const rewrittenTo = (r: Response) =>
  new URL(r.headers.get('x-middleware-rewrite')!).pathname;
const nonceOf = (r: Response) =>
  /'nonce-([^']+)'/.exec(r.headers.get('content-security-policy') ?? '')?.[1];

describe('middleware', () => {
  it.each([
    ['/', '/en'],
    ['/pricing', '/en/pricing'],
    ['/zh', '/zh'],
    ['/zh/status', '/zh/status'],
    // Not a language, so an unknown page.
    ['/zhx', '/en/zhx'],
  ])('finds the page of %s at %s', (path, page) => {
    expect(rewrittenTo(ask(path))).toBe(page);
  });

  it('gives each page one address: /en/pricing is /pricing', () => {
    const answer = ask('/en/pricing?ref=x');
    expect(answer.status).toBe(308);
    expect(answer.headers.get('location')).toBe(
      'https://tropis.example/pricing?ref=x',
    );
  });

  it('answers 404 for an address without a page', () => {
    expect(ask('/zh/nope').status).toBe(404);
    expect(ask('/status').status).toBe(200);
  });

  // It left out every address with a dot, so /en/foo.html was a 404 page with
  // status 200 and no policy.
  it('sees every address that is not a file of the site', () => {
    const sees = (url: string) =>
      unstable_doesMiddlewareMatch({ config, nextConfig, url });
    const files = readdirSync('public', {
      recursive: true,
      withFileTypes: true,
    })
      .filter((f) => f.isFile())
      .map((f) => `${f.parentPath}/${f.name}`.replace(/^public/, ''));
    expect(files.length).toBeGreaterThan(0);
    for (const file of [...files, '/robots.txt', '/sitemap.xml', '/icon.svg']) {
      expect(sees(file), file).toBe(false);
    }
    for (const path of ['/', '/zh', '/foo.html', '/en/foo.html', '/wp/a.php']) {
      expect(sees(path), path).toBe(true);
    }
    expect(ask('/zh/foo.html').status).toBe(404);
  });

  it('gives a page made per request a new nonce every time', () => {
    const [one, two] = [ask('/status'), ask('/status')];
    expect(nonceOf(one)).toBeTruthy();
    expect(nonceOf(one)).not.toBe(nonceOf(two));
    expect(one.headers.get('content-security-policy')).not.toContain(
      "'unsafe-inline'",
    );
  });

  it('leaves the policy of a kept page to the page, but not of a sent form', () => {
    expect(nonceOf(ask('/zh/changelog'))).toBeUndefined();
    expect(nonceOf(ask('/zh/changelog', { method: 'POST' }))).toBeTruthy();
  });

  // Next takes the nonce for its scripts from this request header, so one a
  // visitor sends would end up in the page kept for everybody.
  it('drops a policy the visitor sends', () => {
    const answer = ask('/', {
      headers: { 'content-security-policy': "script-src 'nonce-mine'" },
    });
    expect(
      answer.headers.get('x-middleware-request-content-security-policy'),
    ).toBeNull();
    expect(
      answer.headers.get('x-middleware-override-headers') ?? '',
    ).not.toContain('content-security-policy');
  });
});
