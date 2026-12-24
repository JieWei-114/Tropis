#!/usr/bin/env node
/**
 * The two halves of the console's Content-Security-Policy that depend on the
 * build:
 *
 * - `inlineScriptHashes`: the hash of each inline script. The image build runs
 *
 *     node scripts/csp.mjs <nginx.conf> <dist/index.html>
 *
 *   which fails when one is missing from the policy, so editing the theme
 *   bootstrap without updating the hash breaks the build instead of the page.
 * - `connectSources`: the origins a build calls, for the desktop shell, whose
 *   endpoints are fixed when it is built (apps/desktop/scripts/build-config.mjs).
 *   The image's are filled in when it starts: docker/render-config.sh.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** CSP source of every inline (src-less) script in an HTML document. */
export function inlineScriptHashes(html) {
  const hashes = [];
  for (const match of html.matchAll(
    /<script(\s[^>]*)?>([\s\S]*?)<\/script[^>]*>/gi,
  )) {
    const attrs = match[1] ?? '';
    if (/\ssrc\s*=/i.test(attrs)) continue;
    const digest = createHash('sha256')
      .update(match[2], 'utf8')
      .digest('base64');
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes;
}

/** Origins (and the websocket form of the realtime one) a build connects to. */
export function connectSources(env) {
  const sources = new Set();
  // No defaults: a missing endpoint would leave a CSP pointing at localhost.
  const pick = (key) => {
    if (env[key] && env[key].trim()) return env[key];
    throw new Error(
      `${key} is not set; it needs the absolute URL the bundle calls (e.g. https://api.example.com)`,
    );
  };
  const add = (raw, websocket = false) => {
    let url;
    try {
      url = new URL(raw.trim());
    } catch {
      throw new Error(`not an absolute URL: ${raw}`);
    }
    sources.add(url.origin);
    if (websocket) {
      const ws = /^(https|wss):$/.test(url.protocol) ? 'wss:' : 'ws:';
      sources.add(`${ws}//${url.host}`);
    }
  };
  add(pick('VITE_API_BASE_URL'));
  add(pick('VITE_RPC_URL'));
  add(pick('VITE_ADMIN_RPC_URL'));
  add(pick('VITE_WS_URL'), true);
  if (env.VITE_OTLP_URL?.trim()) add(env.VITE_OTLP_URL);
  return [...sources];
}

/** The inline scripts of `html` the policy in `conf` does not allow. */
export function missingHashes(conf, html) {
  return inlineScriptHashes(html).filter((hash) => !conf.includes(hash));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [confPath, htmlPath] = process.argv.slice(2);
  if (!confPath || !htmlPath) {
    process.stderr.write('usage: csp.mjs <nginx.conf> <index.html>\n');
    process.exit(2);
  }
  const missing = missingHashes(
    readFileSync(confPath, 'utf8'),
    readFileSync(htmlPath, 'utf8'),
  );
  if (missing.length > 0) {
    process.stderr.write(
      `csp: inline script hash missing from the CSP in nginx.conf: ${missing.join(' ')}\n`,
    );
    process.exit(1);
  }
}
