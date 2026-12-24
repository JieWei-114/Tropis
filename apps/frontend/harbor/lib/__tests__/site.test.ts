import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleUrl, SITE_DESCRIPTION, SITE_NAME, siteUrl } from '../site';

const URLS = [
  ['SITE_URL', siteUrl],
  ['CONSOLE_URL', consoleUrl],
] as const;

describe('lib/site', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('exposes a non-empty name and description', () => {
    expect(SITE_NAME.trim()).not.toBe('');
    expect(SITE_DESCRIPTION.trim().length).toBeGreaterThan(20);
  });

  // One image serves staging and production: the value of the moment, not the
  // one of the build.
  it.each(URLS)('%s is read on every call', (name, read) => {
    vi.stubEnv(name, 'https://staging.example.com/');
    expect(read()).toBe('https://staging.example.com');
    vi.stubEnv(name, 'https://example.com');
    expect(read()).toBe('https://example.com');
  });

  it.each(URLS)('%s falls back to the local stack in dev', (name, read) => {
    vi.stubEnv(name, '');
    expect(new URL(read()).hostname).toBe('localhost');
  });

  it.each(URLS)('%s must be set in production, and a URL', (name, read) => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const value of ['', 'example.com']) {
      vi.stubEnv(name, value);
      expect(read).toThrow(`${name} must be an absolute URL`);
    }
  });
});
