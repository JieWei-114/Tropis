import { OpaWasmPolicyAdapter } from '../adapters/opa-wasm/opa-wasm-policy.adapter';
import type {
  PolicyDecision,
  PolicyInput,
  PolicyPort,
  PolicySubject,
} from '../policy.port';

export type PolicyMock = {
  decide: jest.Mock<Promise<PolicyDecision>, [PolicyInput]>;
  permissions: jest.Mock<Promise<string[]>, [PolicySubject]>;
};

export const ALLOWED: PolicyDecision = { allow: true, reason: 'allowed' };
export const DENIED: PolicyDecision = {
  allow: false,
  reason: 'no_role_grants_it',
};

/** A policy that allows until told otherwise, for tests not about the rules. */
export const policyMock = (): PolicyMock => ({
  decide: jest
    .fn<Promise<PolicyDecision>, [PolicyInput]>()
    .mockResolvedValue(ALLOWED),
  permissions: jest
    .fn<Promise<string[]>, [PolicySubject]>()
    .mockResolvedValue([]),
});

/** The rules that ship (policy/authz.rego), so a test sees what a caller would. */
export const shippedPolicy = (): Promise<PolicyPort> =>
  OpaWasmPolicyAdapter.load();
