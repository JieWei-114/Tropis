import { LANGUAGE_TAG, type Locale } from '@/lib/locale';
import type { Messages } from '@/lib/messages';
import { SOURCE_URL } from '@/lib/site';
import { getReleases } from '../server/releases';

export async function ReleaseList({
  locale,
  texts,
}: {
  locale: Locale;
  texts: Messages['changelog'];
}) {
  const releases = await getReleases();
  if (!releases?.length) {
    return (
      <div className="panel">
        <p>{releases ? texts.empty : texts.unavailable}</p>
        <a href={`${SOURCE_URL}/releases`}>{texts.onGitHub}</a>
      </div>
    );
  }
  const date = new Intl.DateTimeFormat(LANGUAGE_TAG[locale], {
    dateStyle: 'long',
    timeZone: 'UTC',
  });
  return (
    <ol className="releases">
      {releases.map((release) => (
        <li key={release.url}>
          <header>
            <h2>
              <a href={release.url}>{release.version}</a>
            </h2>
            <time dateTime={release.date}>
              {date.format(new Date(release.date))}
            </time>
          </header>
          {release.sections.map(({ title, changes }, i) => (
            <section key={i} lang="en">
              {title && <h3>{title}</h3>}
              <ul>
                {changes.map((change, j) => (
                  <li key={j}>{change}</li>
                ))}
              </ul>
            </section>
          ))}
        </li>
      ))}
    </ol>
  );
}
