'use client';

import { useEffect, useState } from 'react';
import { fill, type Messages } from '@/lib/messages';
import { SAMPLES, type Sample } from '../sample';

const HEIGHT = 96;

/** The only part of the page that runs in the browser: it listens to /api/live. */
export function LiveAnswers({ texts }: { texts: Messages['status']['live'] }) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [link, setLink] = useState<'open' | 'lost' | 'full'>('open');

  useEffect(() => {
    const source = new EventSource('/api/live');
    source.onopen = () => setLink('open');
    source.onmessage = ({ data }: MessageEvent<string>) => {
      const sample = JSON.parse(data) as Sample;
      setSamples((seen) => [...seen, sample].slice(-SAMPLES));
    };
    // The browser tries again by itself, except after a refusal.
    source.onerror = () =>
      setLink(source.readyState === EventSource.CLOSED ? 'full' : 'lost');
    return () => source.close();
  }, []);

  if (link === 'full') return <p className="live-note">{texts.full}</p>;
  const latest = samples.at(-1);
  if (!latest) return <p className="live-note">{texts.connecting}</p>;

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
