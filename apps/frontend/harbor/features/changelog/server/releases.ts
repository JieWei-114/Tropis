import 'server-only';
import { isBuilding, releasesUrl } from '@/lib/site';

export interface Release {
  version: string;
  /** ISO time. */
  date: string;
  url: string;
  sections: { title: string; changes: string[] }[];
}

interface GitHubRelease {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
}

/** The text of a Markdown line: links by their words, no marks. */
const plain = (line: string) =>
  line
    .replace(/\s*\(\[[0-9a-f#]+\]\([^)]*\)\)/g, '') // ([#12](…)), ([abc123](…))
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .trim();

/** Headings and list items of a release's notes, which Release Please writes.
 *  Read as text and never put into the page as HTML. */
export function parseNotes(body: string): Release['sections'] {
  const sections: Release['sections'] = [];
  for (const line of body.split('\n')) {
    const heading = /^###\s+(.+)/.exec(line);
    const item = /^[*-]\s+(.+)/.exec(line);
    if (heading) sections.push({ title: plain(heading[1]), changes: [] });
    else if (item) {
      if (sections.length === 0) sections.push({ title: '', changes: [] });
      sections.at(-1)!.changes.push(plain(item[1]));
    }
  }
  return sections.filter(({ changes }) => changes.length > 0);
}

/** What was read last, for when GitHub does not answer. */
let known: Release[] | null = null;

/** The releases, newest first; null when they cannot be read and never were. */
export async function getReleases(): Promise<Release[] | null> {
  if (isBuilding()) return null;
  try {
    const answer = await fetch(releasesUrl(), {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    const releases = (await answer.json()) as GitHubRelease[];
    known = releases
      // Not the client library's (sdk-v1.2.3), nor the entry that carries the
      // desktop app's list of updates.
      .filter(
        (r) =>
          !r.draft &&
          !r.prerelease &&
          r.published_at &&
          /^v\d/.test(r.tag_name),
      )
      .map((r) => ({
        version: r.name || r.tag_name,
        date: r.published_at!,
        url: r.html_url,
        sections: parseNotes(r.body ?? ''),
      }));
  } catch (error) {
    console.warn('the list of releases could not be read:', error);
  }
  return known;
}
