/**
 * Keyed HMAC: proof that this system wrote a value, for values that go out
 * and come back (a refresh token, the OAuth state). Symmetric on purpose:
 * nobody else ever has to check them, and it is cheaper than a signature.
 *
 * Each purpose has its own key, derived from one master key, so a value
 * made for one can never pass as another.
 */
export const KEYED_HMAC = Symbol('KEYED_HMAC');

export type HmacPurpose = 'refresh-token' | 'oauth-state';

export interface KeyedHmacPort {
  /** base64url tag of `data`, made with the current key. */
  tag(purpose: HmacPurpose, data: string): Promise<string>;
  /** Constant-time check against the current key, then the previous one. */
  verify(purpose: HmacPurpose, data: string, tag: string): Promise<boolean>;
}
