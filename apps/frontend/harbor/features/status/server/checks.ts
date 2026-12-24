import 'server-only';
import { backendRpcUrl, backendUrl } from '@/lib/site';
import { traceHeaders } from '@/lib/trace-headers';

export type State = 'up' | 'slow' | 'down' | 'absent';
export interface Check {
  state: State;
  /** How long the answer took; null without one. */
  ms: number | null;
}

const TIMEOUT_MS = 3_000;
/** An answer this late is one a person waits for. */
const SLOW_MS = 1_000;

/** Asks once, and judges the answer by `healthy`. Never throws. */
async function ask(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  healthy: (answer: Response) => boolean | Promise<boolean>,
): Promise<Check> {
  const start = performance.now();
  try {
    const answer = await fetch(url, {
      ...init,
      headers: { ...init.headers, ...traceHeaders() },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const ok = await healthy(answer);
    const ms = Math.max(1, Math.round(performance.now() - start));
    if (!ok) return { state: 'down', ms: null };
    return { state: ms > SLOW_MS ? 'slow' : 'up', ms };
  } catch (error) {
    console.warn(`status check of ${url} failed:`, error);
    return { state: 'down', ms: null };
  }
}

const ABSENT: Check = { state: 'absent', ms: null };

export async function checkApi(): Promise<Check> {
  const base = backendUrl();
  if (!base) return ABSENT;
  return ask(`${base}/api/health`, {}, (answer) => answer.ok);
}

/** The standard gRPC health service, asked over the Connect protocol. */
export async function checkRpc(): Promise<Check> {
  const base = backendRpcUrl();
  if (!base) return ABSENT;
  return ask(
    `${base}/grpc.health.v1.Health/Check`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    },
    async (answer) =>
      answer.ok &&
      ((await answer.json()) as { status?: string }).status === 'SERVING',
  );
}
