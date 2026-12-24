/**
 * Human check — asks whether a person, not a script, sent a public write. The
 * browser solves a challenge and gets a token; the server has the token
 * verified. Rate limits bound what one address may do; this is for the
 * traffic that comes from thousands of addresses.
 */
export const HUMAN_CHECK = Symbol('HUMAN_CHECK');

export interface HumanCheckRequest {
  /** What the client sent in `x-human-check`; '' when nothing. */
  token: string;
  /** What the challenge was solved for: a token for one form opens no other. */
  action: string;
  clientIp: string;
}

export interface HumanCheckPort {
  /**
   * Whether the token proves a person. Rejects when that cannot be found out
   * (CapabilityUnavailableError, or the adapter's configuration is refused);
   * what to do then is the caller's decision.
   */
  verify(request: HumanCheckRequest): Promise<boolean>;
}

export const HUMAN_CHECK_ADAPTERS = ['turnstile', 'disabled'] as const;
export type HumanCheckAdapterName = (typeof HUMAN_CHECK_ADAPTERS)[number];
