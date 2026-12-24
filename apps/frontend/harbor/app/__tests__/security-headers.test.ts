// @vitest-environment node
import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config.mjs';

describe('harbor security headers', () => {
  it('sends the hardening headers on every route', async () => {
    const [rule] = (await nextConfig.headers?.()) ?? [];
    const headers = Object.fromEntries(
      rule.headers.map((h) => [h.key.toLowerCase(), h.value]),
    );
    expect(rule.source).toBe('/:path*');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['permissions-policy']).toContain('camera=()');
    expect(headers['strict-transport-security']).toMatch(/max-age=\d+/);
  });
});
