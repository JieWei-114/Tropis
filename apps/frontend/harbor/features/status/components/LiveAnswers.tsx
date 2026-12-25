'use client';

import { useEffect, useState } from 'react';
import { fill, type Messages } from '@/lib/messages';
import { SAMPLES, type Sample } from '../sample';

const HEIGHT = 96;
/** Between two tries after a refusal, e.g. while a new version is rolled out. */
const RETRY_MS = 10_000;

/** The only part of the page that runs in the browser: it listens to /api/live. */
export function LiveAnswers({ texts }: { texts: Messages['status']['live'] }) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [link, setLink] = useState<'open' | 'lost' | 'full'>('open');

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      source = new EventSource('/api/live');
      // A full server ends the stream after saying so: that is no failure.
      const unlessFull = (next: 'open' | 'lost') => () =>
        setLink((now) => (now === 'full' ? now : next));
      source.onopen = unlessFull('open');
      source.addEventListener('full', () => setLink('full'));
      source.onmessage = ({ data }: MessageEvent<string>) => {
        const sample = JSON.parse(data) as Sample;
        setLink('open');
        // A new EventSource does not say what it saw last, so it is sent
        // everything again.
        setSamples((seen) =>
          seen.some(({ id }) => id === sample.id)
            ? seen
            : [...seen, sample].slice(-SAMPLES),
        );
      };
      source.onerror = () => {
        unlessFull('lost')();
        // The browser tries again by itself, except after a refusal.
        if (source.readyState === EventSource.CLOSED) {
          retry = setTimeout(connect, RETRY_MS);
        }
      };
    };
    connect();
    return () => {
      clearTimeout(retry);
      source.close();
    };
  }, []);

  if (link === 'full') return <p className="live-note">{texts.full}</p>;
  const latest = samples.at(-1);
  if (!latest) {
    return (
      <p className="live-note">
        {link === 'lost' ? texts.reconnecting : texts.connecting}
      </p>
    );
  }

  const slowest = Math.max(...samples.map(({ ms }) => ms ?? 0), 1);
  return (
    <div className="live">
      <p className="live-latest">
        <strong>
          {latest.ms === null
            ? texts.failed
            : fill(texts.latest, { ms: latest.ms })}
        </strong>{' '}
        <span>{link === 'lost' ? texts.reconnecting : texts.latestLabel}</span>
      </p>
      <svg
        role="img"
        aria-label={fill(texts.chart, { ms: slowest })}
        viewBox={`0 0 ${SAMPLES * 10} ${HEIGHT}`}
        preserveAspectRatio="none"
      >
        {samples.map(({ id, ms }, i) => {
          // No answer is a full-height bar in the colour of errors.
          const height =
            ms === null ? HEIGHT : Math.max(3, (ms / slowest) * HEIGHT);
          return (
            <rect
              key={id}
              className={ms === null ? 'failed' : undefined}
              x={(SAMPLES - samples.length + i) * 10 + 1}
              y={HEIGHT - height}
              width={8}
              height={height}
            >
              <title>
                {ms === null ? texts.failed : fill(texts.latest, { ms })}
              </title>
            </rect>
          );
        })}
      </svg>
      <p className="live-axis" aria-hidden="true">
        <span>{texts.older}</span>
        <span>{texts.now}</span>
      </p>
    </div>
  );
}
