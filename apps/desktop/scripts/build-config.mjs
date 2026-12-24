#!/usr/bin/env node
/**
 * Writes src-tauri/gen/build.conf.json, a `tauri build --config` overlay whose
 * CSP connect-src names the endpoints this build of helm calls (the same
 * VITE_* values Vite reads: helm's .env files, then the environment), and
 * which turns updates on when the build is given the public key they are signed
 * for (src-tauri/src/update.rs).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

export function parseDotenv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const match =
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    out[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export function buildEnv(processEnv = process.env, helmDir = HELM) {
  const fromFiles = {};
  for (const name of ENV_FILES) {
    const path = join(helmDir, name);
    if (existsSync(path))
      Object.assign(fromFiles, parseDotenv(readFileSync(path, 'utf8')));
  }
  return { ...fromFiles, ...processEnv };
}

export function cspOverlay(baseCsp, env) {
  return {
    app: {
      security: {
        csp: {
          ...baseCsp,
          'connect-src': ["'self'", ...IPC, ...connectSources(env)].join(' '),
        },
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const base = JSON.parse(readFileSync(CONF, 'utf8')).app.security.csp;
  mkdirSync(dirname(OUT), { recursive: true });
  const env = buildEnv();
  const overlay = { ...cspOverlay(base, env), ...updaterOverlay(env) };
  writeFileSync(OUT, `${JSON.stringify(overlay, null, 2)}\n`);
  process.stdout.write(`build-config: wrote ${OUT}\n`);
}
