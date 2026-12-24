import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The console's Content-Security-Policy lives in nginx.conf, and the container
 * fills in the endpoints when it starts (docker/render-config.sh). These tests
 * pin the ways it can silently break the page: a stale inline-script hash, a
 * connect-src that does not name the endpoints the bundle calls, and a value
 * that would become code.
 */

const ROOT = join(__dirname, '..', '..');
const CONF = join(ROOT, 'nginx.conf');
const HTML = join(ROOT, 'index.html');

const read = (p: string) => readFileSync(p, 'utf8');

const ENDPOINTS = {
  VITE_API_BASE_URL: 'https://api.example.com',
  VITE_RPC_URL: 'https://rpc.example.com/',
  VITE_ADMIN_RPC_URL: 'https://admin-rpc.example.com',
  VITE_WS_URL: 'https://api.example.com',
  VITE_SITE_URL: 'https://app.example.com',
  VITE_TENANT_ID: 'acme',
};

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-config-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Starts the "container" with `env`; what it wrote, or its error. */
function start(env: Record<string, string>) {
  const run = spawnSync('sh', [join(ROOT, 'docker', 'render-config.sh')], {
    env: {
      PATH: process.env.PATH ?? '',
      TROPIS_CONFIG_DIR: dir,
      TROPIS_NGINX_TEMPLATE: CONF,
      ...env,
    },
    encoding: 'utf8',
  });
  if (run.status !== 0) return { error: run.stderr };
  return {
    conf: read(join(dir, 'server.conf')),
    config: JSON.parse(
      read(join(dir, 'config.js')).replace(
        /^window\.__TROPIS_CONFIG__ = (.*);\n$/,
        '$1',
      ),
    ) as Record<string, string>,
  };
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

  it('names the origins of the environment in connect-src, and gives the bundle the same ones', () => {
    const { conf, config } = start({
      ...ENDPOINTS,
      VITE_OTLP_URL: 'https://otlp.example.com/otlp',
      VITE_TRACES_SAMPLE_RATIO: '0.1',
      VITE_TOOL_URLS: 'grafana=https://g.example.com/a,jaeger=https://j.co:1',
    });
    expect(conf).not.toContain('__CSP_CONNECT_SRC__');
    for (const policy of csp(conf!)) {
      expect(policy).toContain(
        "connect-src 'self' https://api.example.com https://rpc.example.com https://admin-rpc.example.com wss://api.example.com https://otlp.example.com;",
      );
    }
    expect(config).toEqual({
      ...ENDPOINTS,
      VITE_OTLP_URL: 'https://otlp.example.com/otlp',
      VITE_TRACES_SAMPLE_RATIO: '0.1',
      VITE_TURNSTILE_SITE_KEY: '',
      VITE_OAUTH_PROVIDERS: '',
      VITE_TOOL_URLS: 'grafana=https://g.example.com/a,jaeger=https://j.co:1',
    });
  });

  it('allows the origin of the human check only where one is configured', () => {
    const without = csp(start(ENDPOINTS).conf!);
    const withKey = csp(
      start({ ...ENDPOINTS, VITE_TURNSTILE_SITE_KEY: '0x4AAA_b-c' }).conf!,
    );
    expect(without).toHaveLength(withKey.length);
    for (const policy of without) {
      expect(policy).not.toMatch(/cloudflare|__CSP/);
      expect(policy).toContain("frame-src 'self';");
    }
    for (const policy of withKey) {
      expect(policy).toMatch(
        /script-src 'self' 'sha256-[^']+' https:\/\/challenges\.cloudflare\.com;/,
      );
      expect(policy).toContain(
        "frame-src 'self' https://challenges.cloudflare.com;",
      );
    }
  });

  // A console without its endpoints would call localhost.
  it.each(Object.keys(ENDPOINTS))(
    'does not start without %s, and names it',
    (key) => {
      expect(start({ ...ENDPOINTS, [key]: '' }).error).toContain(
        `${key} is not set`,
      );
    },
  );

  it.each([
    ['VITE_API_BASE_URL', 'https://a.example"; add_header X-Evil "1'],
    ['VITE_API_BASE_URL', "https://a.example 'unsafe-inline'"],
    ['VITE_RPC_URL', 'https://a.example\nhttps://b.example'],
    ['VITE_RPC_URL', 'rpc.example.com'],
    ['VITE_TENANT_ID', '"};alert(1);//'],
    ['VITE_TRACES_SAMPLE_RATIO', '2'],
    ['VITE_TURNSTILE_SITE_KEY', '"};alert(1);//'],
    ['VITE_OAUTH_PROVIDERS', 'google,facebook'],
    ['VITE_TOOL_URLS', 'grafana=javascript:alert(1)'],
    ['VITE_TOOL_URLS', 'grafana=https://a.example"};alert(1);//'],
  ])('refuses a value that is not one: %s=%s', (key, value) => {
    expect(start({ ...ENDPOINTS, [key]: value }).error).toContain(key);
  });

  it('fails the image build when the inline script changed without the hash', () => {
    const edited = join(dir, 'index.html');
    const check = (html: string) =>
      execFileSync(
        process.execPath,
        [join(ROOT, 'scripts', 'csp.mjs'), CONF, html],
        { stdio: 'pipe' },
      );
    expect(() => check(HTML)).not.toThrow();
    writeFileSync(
      edited,
      read(HTML).replace('<script>', '<script>/* edited */'),
    );
    expect(() => check(edited)).toThrow(/inline script hash/);
  });
});
