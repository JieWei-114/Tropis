import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The console's Content-Security-Policy lives in nginx.conf and is rendered
 * per build by scripts/render-nginx-conf.mjs. These tests pin the two ways it
 * can silently break the page: a stale inline-script hash, and a connect-src
 * that does not name the endpoints the bundle calls.
 */

const ROOT = join(__dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'render-nginx-conf.mjs');
const CONF = join(ROOT, 'nginx.conf');
const HTML = join(ROOT, 'index.html');

const read = (p: string) => readFileSync(p, 'utf8');

const ENDPOINTS = {
  VITE_API_BASE_URL: 'https://api.example.com',
  VITE_RPC_URL: 'https://rpc.example.com/',
  VITE_ADMIN_RPC_URL: 'https://admin-rpc.example.com',
  VITE_WS_URL: 'https://api.example.com',
};

function render(env: Record<string, string>, html = HTML): string {
  return execFileSync(process.execPath, [SCRIPT, CONF, html], {
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
  });
}

function csp(conf: string): string[] {
  return [
    ...conf.matchAll(/add_header Content-Security-Policy "([^"]+)"/g),
  ].map((m) => m[1]);
}

describe('helm Content-Security-Policy', () => {
  it('allows the inline theme script of index.html by its hash', () => {
    const scripts = [
      ...read(HTML).matchAll(/<script>([\s\S]*?)<\/script[^>]*>/gi),
    ];
    expect(scripts).toHaveLength(1);
    const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
    const policies = csp(read(CONF));
    expect(policies.length).toBeGreaterThanOrEqual(2);
    for (const policy of policies) {
      expect(policy).toContain(`'sha256-${hash}'`);
      expect(policy).not.toContain("script-src 'self' 'unsafe-inline'");
      expect(policy).toContain("frame-ancestors 'none'");
    }
  });

  it('names the API, RPC, admin RPC and realtime origins of the build in connect-src', () => {
    const out = render(ENDPOINTS);
    expect(out).not.toContain('__CSP_CONNECT_SRC__');
    for (const policy of csp(out)) {
      expect(policy).toContain(
        "connect-src 'self' https://api.example.com https://rpc.example.com https://admin-rpc.example.com wss://api.example.com;",
      );
    }
  });

  // Reproduces the gap: a missing endpoint fell back to localhost, so an
  // image built without its variables shipped a CSP for the dev stack.
  it('fails the render, naming the key, when an endpoint is missing', () => {
    expect(() =>
      render({
        VITE_API_BASE_URL: 'https://api.example.com',
        VITE_WS_URL: 'https://api.example.com',
      }),
    ).toThrow(/VITE_RPC_URL is not set/);
  });

  it('fails the render when the inline script changed without the hash', () => {
    const tmp = join(ROOT, 'node_modules', '.tmp-csp-index.html');
    const html = read(HTML).replace('<script>', '<script>/* edited */');
    writeFileSync(tmp, html);
    try {
      expect(() => render(ENDPOINTS, tmp)).toThrow(/inline script hash/);
    } finally {
      rmSync(tmp, { force: true });
    }
  });
});
