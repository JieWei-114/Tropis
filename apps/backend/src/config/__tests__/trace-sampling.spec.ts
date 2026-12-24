import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT_CONTEXT, SpanKind, TraceFlags, trace } from '@opentelemetry/api';
import { tracing } from '@opentelemetry/sdk-node';

const OVERLAY = join(
  __dirname,
  '../../../../../infra/k8s/overlays/prod/kustomization.yaml',
);

describe('trace sampling in prod', () => {
  const samplers: Record<string, tracing.Sampler> = {
    always_on: new tracing.AlwaysOnSampler(),
    parentbased_always_on: new tracing.ParentBasedSampler({
      root: new tracing.AlwaysOnSampler(),
    }),
  };

  // The collector can only keep the failed calls it is sent, and the flag is
  // the caller's to set.
  it('sends a trace its caller asked not to keep', () => {
    const [, configured] = /- OTEL_TRACES_SAMPLER=(\S+)/.exec(
      readFileSync(OVERLAY, 'utf8'),
    )!;
    const traceId = 'a'.repeat(32);
    const caller = trace.setSpanContext(ROOT_CONTEXT, {
      traceId,
      spanId: 'b'.repeat(16),
      traceFlags: TraceFlags.NONE,
      isRemote: true,
    });

    const { decision } = samplers[configured].shouldSample(
      caller,
      traceId,
      'call',
      SpanKind.SERVER,
      {},
      [],
    );

    expect(decision).toBe(tracing.SamplingDecision.RECORD_AND_SAMPLED);
  });
});
