import { liveResponse } from '@/features/status';
import { backendUrl } from '@/lib/site';

export const dynamic = 'force-dynamic';

/** Answer times of the backend while they are measured, for /status. */
export function GET(request: Request): Response {
  if (!backendUrl()) return new Response(null, { status: 404 });
  return liveResponse(request);
}
