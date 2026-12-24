#!/usr/bin/env node
/**
 * Writes the list of updates (latest.json) that installed apps ask for:
 *
 *   node updates-manifest.mjs <version> <dir> <base url> [<announced>] > latest.json
 *
 * <dir> holds what desktop-release.yml built: the file each platform updates
 * from, and its signature in `<file>.sig`. <announced> is the latest.json that
 * is out now, if there is one.
 * An app installs an archive only when that signature is one of the key it was
 * built with, so this file needs no protection of its own.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The names Tauri's updater looks itself up by, and how the name of the file
 * for it ends. An app installed from the .deb updates from a .deb only.
 */
export const TARGETS = {
  'darwin-aarch64': '_darwin-aarch64.app.tar.gz',
  'darwin-x86_64': '_darwin-x86_64.app.tar.gz',
  'linux-x86_64': '_linux-x86_64.AppImage',
  'linux-x86_64-deb': '_linux-x86_64.deb',
  'windows-x86_64': '_windows-x86_64.exe',
};

const isOlder = (version, than) =>
  version.localeCompare(than, 'en', { numeric: true }) < 0;

export function manifest(version, dir, baseUrl, announced, now = new Date()) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`not a version: ${version}`);
  }
  // Apps in between would no longer hear of the newer one.
  if (announced && isOlder(version, announced.version)) {
    throw new Error(`${announced.version} is already announced`);
  }
  const platforms = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sig'))) {
    const archive = file.slice(0, -'.sig'.length);
    const target = Object.keys(TARGETS).find((t) =>
      archive.endsWith(TARGETS[t]),
    );
    if (!target || platforms[target]) {
      throw new Error(`which platform is ${archive} for?`);
    }
    platforms[target] = {
      signature: readFileSync(join(dir, file), 'utf8').trim(),
      url: `${baseUrl}/${encodeURIComponent(archive)}`,
    };
  }
  // Left out, a platform would stay on its old version and nobody would know.
  const missing = Object.keys(TARGETS).filter((t) => !platforms[t]);
  if (missing.length > 0) {
    throw new Error(`no signed archive for ${missing.join(', ')}`);
  }
  return { version, pub_date: now.toISOString(), platforms };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, dir, baseUrl, announcedPath] = process.argv.slice(2);
  const announced =
    announcedPath && JSON.parse(readFileSync(announcedPath, 'utf8'));
  process.stdout.write(
    `${JSON.stringify(manifest(version, dir, baseUrl, announced), null, 2)}\n`,
  );
}
