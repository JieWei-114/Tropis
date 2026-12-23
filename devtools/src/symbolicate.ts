/**
 * Turns the stack of a reported console error (Loki: `exception_stacktrace`
 * of service tropis-helm) back into source lines. Reads it from stdin.
 *
 * The source maps are not served with the console. MAPS is a directory that
 * has them: a local build's (the default), or those of the release named by
 * the error's service.version:
 *
 *   docker build -f apps/frontend/helm/Dockerfile --target sourcemaps --output maps .
 *
 * Run: `pbpaste | make symbolicate [MAPS=<dir>]`
 */
import { existsSync, readFileSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { basename, join } from 'node:path';

const MAPS = process.env.MAPS || '../apps/frontend/helm/dist/assets';
const POSITION = /([^/\s(@]+\.js):(\d+):(\d+)/;
const maps = new Map<string, SourceMap | null>();

function mapOf(file: string): SourceMap | null {
  let map = maps.get(file);
  if (map === undefined) {
    const path = join(MAPS, `${basename(file)}.map`);
    map = existsSync(path)
      ? new SourceMap(JSON.parse(readFileSync(path, 'utf8')))
      : null;
    if (!map) console.error(`no source map for ${file} in ${MAPS}`);
    maps.set(file, map);
  }
  return map;
}

for (const line of readFileSync(0, 'utf8').split('\n')) {
  const [, file, row, column] = POSITION.exec(line) ?? [];
  const entry =
    file && mapOf(file)?.findEntry(Number(row) - 1, Number(column) - 1);
  console.log(
    entry && 'originalSource' in entry
      ? `    at ${entry.originalSource}:${entry.originalLine + 1}:${entry.originalColumn + 1}`
      : line,
  );
}
