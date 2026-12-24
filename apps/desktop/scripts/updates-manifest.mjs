#!/usr/bin/env node
/**
 * Writes the list of updates (latest.json) that installed apps ask for:
 *
 *   node updates-manifest.mjs <version> <dir> <base url> > latest.json
 *
 * <dir> holds what desktop-release.yml built: the archive of each platform,
 * named `<anything>_<target>.<ext>`, and its signature in `<archive>.sig`.
 * An app installs an archive only when that signature is one of the key it was
 * built with, so this file needs no protection of its own.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The names Tauri's updater looks itself up by. */
export const TARGETS = [
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-x86_64',
  'windows-x86_64',
];

export function manifest(version, dir, baseUrl, now = new Date()) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`not a version: ${version}`);
  }
  const platforms = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sig'))) {
    const archive = file.slice(0, -'.sig'.length);
    const target = TARGETS.find((t) => archive.includes(`_${t}.`));
    if (!target || platforms[target]) {
      throw new Error(`which platform is ${archive} for?`);
    }
    platforms[target] = {
      signature: readFileSync(join(dir, file), 'utf8').trim(),
      url: `${baseUrl}/${encodeURIComponent(archive)}`,
    };
  }
  // Left out, a platform would stay on its old version and nobody would know.
  const missing = TARGETS.filter((t) => !platforms[t]);
  if (missing.length > 0) {
    throw new Error(`no signed archive for ${missing.join(', ')}`);
  }
  return { version, pub_date: now.toISOString(), platforms };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [version, dir, baseUrl] = process.argv.slice(2);
  process.stdout.write(
    `${JSON.stringify(manifest(version, dir, baseUrl), null, 2)}\n`,
  );
}
