'use client';

import { useEffect } from 'react';
import { startReporting } from '../report';

/** Shows nothing: reports the speed and the errors of the page around it. */
export function Telemetry({ url, release }: { url: string; release: string }) {
  useEffect(() => startReporting(url, release), [url, release]);
  return null;
}
