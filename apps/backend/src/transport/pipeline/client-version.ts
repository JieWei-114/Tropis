import { AppError } from '../../kernel/errors';

const CLIENT = /^([a-z]+)@(\d{1,5})\.(\d{1,5})\.(\d{1,5})/;

type Version = readonly [number, number, number];

function parse(value: string): { platform: string; version: Version } | null {
  const match = CLIENT.exec(value);
  if (!match) return null;
  const [major, minor, patch] = match.slice(2).map(Number);
  return { platform: match[1], version: [major, minor, patch] };
}

const isOlder = (a: Version, b: Version): boolean => {
  const i = a.findIndex((part, at) => part !== b[at]);
  return i >= 0 && a[i] < b[i];
};

/** `ios@1.2.0,desktop@1.3.0`: each platform at most once. */
export function parseMinimums(value: string): Map<string, Version> {
  const minimums = new Map<string, Version>();
  for (const part of value.split(',').filter((p) => p.trim())) {
    const entry = parse(part.trim());
    if (!entry || minimums.has(entry.platform)) {
      throw new Error(`"${part}" is not <platform>@<major.minor.patch>, once`);
    }
    minimums.set(entry.platform, entry.version);
  }
  return minimums;
}

/**
 * Refuses an app older than its platform's minimum (MIN_CLIENT_VERSIONS) with
 * CLIENT_TOO_OLD, on which it asks its user to update.
 *
 * A store app cannot be rolled back, and stays on a phone for months. An API
 * it calls can only be removed once nobody has that version any more, or once
 * those who have are told so; without this they see errors nobody understands.
 *
 * A caller that names no version, or one it does not know, is let through:
 * partners and scripts send none. This is a courtesy to our own apps, not a
 * defence, since anyone can send any version.
 */
export function clientVersionCheck(
  minimumVersions: string | undefined,
): (header: string | null | undefined) => void {
  const minimums = parseMinimums(minimumVersions ?? '');
  return (header) => {
    const client = header && minimums.size > 0 ? parse(header) : null;
    const minimum = client && minimums.get(client.platform);
    if (!client || !minimum || !isOlder(client.version, minimum)) return;
    throw new AppError('CLIENT_TOO_OLD', {
      detail: `${client.platform} ${client.version.join('.')} is older than ${minimum.join('.')}, the oldest this server works with`,
    });
  };
}
