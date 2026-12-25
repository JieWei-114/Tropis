#!/usr/bin/env node
/**
 * Writes src-tauri/gen/build.conf.json, a `tauri build --config` overlay whose
 * CSP names the endpoints this build of helm calls (the same VITE_* values
 * Vite reads: helm's .env files, then the environment), which lets the page
 * open this build's tool addresses in the browser, and which turns updates on when the build is given the public key they are signed
 * for (src-tauri/src/update.rs).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { connectSources } from '../../frontend/helm/scripts/csp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELM = join(HERE, '..', '..', 'frontend', 'helm');
const CONF = join(HERE, '..', 'src-tauri', 'tauri.conf.json');
const OUT = join(HERE, '..', 'src-tauri', 'gen', 'build.conf.json');
const ENV_FILES = [
  '.env',
  '.env.local',
  '.env.production',
  '.env.production.local',
];
const IPC = ['ipc:', 'http://ipc.localhost'];

export function buildEnv(processEnv = process.env, helmDir = HELM) {
  const fromFiles = {};
  for (const name of ENV_FILES) {
    const path = join(helmDir, name);
    if (existsSync(path))
      Object.assign(fromFiles, parseEnv(readFileSync(path, 'utf8')));
  }
  return { ...fromFiles, ...processEnv };
}

/** The human check on sign-up loads its script and frame from Cloudflare. */
const CHALLENGE = 'https://challenges.cloudflare.com';

/**
 * The links of the System page (VITE_TOOL_URLS, `name=URL,…`). The opener
 * plugin takes over a click on a link to a new window and asks the shell to
 * open it, so the page is allowed these addresses, exactly, and no other.
 */
function toolCapabilities(env) {
  const allow = (env.VITE_TOOL_URLS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const url = new URL(item.slice(item.indexOf('=') + 1));
      if (!/^https?:$/.test(url.protocol)) {
        throw new Error(`VITE_TOOL_URLS: not a web address: ${item}`);
      }
      // As the plugin sends it; the scope is a glob, so its signs are escaped.
      return { url: url.href.replace(/[*?[\]]/g, '[$&]') };
    });
  // None named: Tauri takes every file of capabilities/, which is `default`.
  if (allow.length === 0) return [];
  return [
    'default',
    {
      identifier: 'open-tools',
      windows: ['main'],
      permissions: [{ identifier: 'opener:allow-open-url', allow }],
    },
  ];
}

export function securityOverlay(baseCsp, env) {
  const challenge = env.VITE_TURNSTILE_SITE_KEY?.trim()
    ? {
        'script-src': `${baseCsp['script-src']} ${CHALLENGE}`,
        'frame-src': `'self' ${CHALLENGE}`,
      }
    : {};
  return {
    app: {
      security: {
        csp: {
          ...baseCsp,
          ...challenge,
          'connect-src': ["'self'", ...IPC, ...connectSources(env)].join(' '),
        },
        capabilities: toolCapabilities(env),
      },
    },
  };
}

/**
 * One fixed release of the repository, which desktop-release.yml keeps
 * current. Not `releases/latest`: that can be a release of the SDK.
 */
const UPDATES_URL =
  'https://github.com/JieWei-114/Tropis/releases/download/desktop-latest/latest.json';

/** Updates: only for a build that knows whose signature to trust. */
export function updaterOverlay(env) {
  const pubkey = env.TROPIS_UPDATER_PUBKEY?.trim();
  if (!pubkey) return {};
  return {
    // The signed archive next to each installer (needs
    // TAURI_SIGNING_PRIVATE_KEY when bundling).
    bundle: { createUpdaterArtifacts: true },
    plugins: {
      updater: {
        pubkey,
        endpoints: [env.TROPIS_UPDATES_URL?.trim() || UPDATES_URL],
      },
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const base = JSON.parse(readFileSync(CONF, 'utf8')).app.security.csp;
  mkdirSync(dirname(OUT), { recursive: true });
  const env = buildEnv();
  const overlay = { ...securityOverlay(base, env), ...updaterOverlay(env) };
  writeFileSync(OUT, `${JSON.stringify(overlay, null, 2)}\n`);
  process.stdout.write(`build-config: wrote ${OUT}\n`);
}
