// Liveness probe target (infra/k8s/base/harbor/deployment.yaml): answers from
// the Node server without rendering a page, so a slow SSR render under load
// fails readiness (the pod leaves rotation) instead of liveness (every pod
// restarted at once).
export const dynamic = 'force-static';

export function GET(): Response {
  return new Response('ok', { headers: { 'content-type': 'text/plain' } });
}
