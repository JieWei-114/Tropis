import { Suspense } from 'react';
import type { Messages } from '@/lib/messages';
import { checkApi, checkRpc, type Check } from '../server/checks';
import { CheckResult, CheckRow } from './CheckRow';

/**
 * Streamed: the page is sent at once with "Checking…" in each row, and every
 * answer follows in the same response when it is there. One part that does
 * not answer keeps neither the page nor the other rows waiting.
 */
export function StatusList({ texts }: { texts: Messages['status'] }) {
  // Asked together; each row waits for its own.
  const checks: [keyof typeof texts.parts, Promise<Check>][] = [
    ['site', Promise.resolve({ state: 'up', ms: null })],
    ['api', checkApi()],
    ['rpc', checkRpc()],
  ];
  return (
    <ul className="checks">
      {checks.map(([part, check]) => (
        <CheckRow key={part} part={part} texts={texts}>
          <Suspense
            fallback={
              <span className="state state-wait">{texts.checking}</span>
            }
          >
            <CheckResult check={check} texts={texts} />
          </Suspense>
        </CheckRow>
      ))}
    </ul>
  );
}
