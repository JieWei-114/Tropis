import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT_CONTEXT, SpanKind, TraceFlags, trace } from '@opentelemetry/api';
import { tracing } from '@opentelemetry/sdk-node';

const OVERLAY = join(
  __dirname,
  '../../../../../infra/k8s/overlays/prod/kustomization.yaml',
);

/** The value the prod overlay gives a variable. */
function configured(name: string): string {
  const text = readFileSync(OVERLAY, 'utf8');
  return new RegExp(`- ${name}=(\\S+)`).exec(text)![1];
}

// Reproduces the gap: the SDK sends every request with the sampled flag set,
// and a parent-based sampler obeys that flag, so prod kept every trace.
describe('trace sampling in prod', () => {
  const samplers: Record<string, (ratio: number) => tracing.Sampler> = {
    traceidratio: (ratio) => new tracing.TraceIdRatioBasedSampler(ratio),
    parentbased_traceidratio: (ratio) =>
      new tracing.ParentBasedSampler({
        root: new tracing.TraceIdRatioBasedSampler(ratio),
      }),
  };

  it('keeps its share of the traces callers ask to be kept', () => {
    const ratio = Number(configured('OTEL_TRACES_SAMPLER_ARG'));
    const sampler = samplers[configured('OTEL_TRACES_SAMPLER')](ratio);
    const calls = 5_000;
    let kept = 0;
    for (let i = 0; i < calls; i++) {
      const traceId = randomBytes(16).toString('hex');
      const caller = trace.setSpanContext(ROOT_CONTEXT, {
        traceId,
        spanId: randomBytes(8).toString('hex'),
        traceFlags: TraceFlags.SAMPLED,
        isRemote: true,
      });
      const { decision } = sampler.shouldSample(
        caller,
        traceId,
        'call',
        SpanKind.SERVER,
        {},
        [],
      );
      if (decision === tracing.SamplingDecision.RECORD_AND_SAMPLED) kept += 1;
    }
    expect(kept / calls).toBeGreaterThan(ratio * 0.7);
    expect(kept / calls).toBeLessThan(ratio * 1.3);
  });
});
