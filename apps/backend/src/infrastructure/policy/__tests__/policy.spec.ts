import { OpaWasmPolicyAdapter } from '../adapters/opa-wasm/opa-wasm-policy.adapter';
import type { PolicyPort } from '../policy.port';
import { describePolicyPort } from './policy.conformance';

/** An adapter over an engine that answers `result`, or throws it. */
const over = (evaluate: () => unknown): PolicyPort =>
  Reflect.construct(OpaWasmPolicyAdapter, [{ evaluate }]) as PolicyPort;

// In process, so the conformance suite needs no container and runs here.
describePolicyPort('opa-wasm', {
  live: { make: () => OpaWasmPolicyAdapter.load() },
  broken: {
    make: () =>
      over(() => {
        throw new WebAssembly.RuntimeError('unreachable');
      }),
  },
});

describe('OpaWasmPolicyAdapter', () => {
  it('does not load a module that is not the policy', async () => {
    await expect(
      OpaWasmPolicyAdapter.load(Buffer.from('not wasm')),
    ).rejects.toThrow();
  });

  it.each([[[]], [[{ result: {} }]], [[{ result: { allow: 'yes' } }]]])(
    'takes an answer without a decision (%j) as no answer, never as a yes',
    async (answer) => {
      await expect(
        over(() => answer).decide({
          subject: { id: 'u1', tenant: 'acme', roles: ['admin'] },
          action: 'read',
          resource: { type: 'user' },
        }),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    },
  );
});
