import { CapabilityUnavailableError } from '../../../capability';
import type { HumanCheckPort, HumanCheckRequest } from '../../human-check.port';

export const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** A person is waiting for the form to answer. */
export const TURNSTILE_TIMEOUT_MS = 3_000;
/** Longest token Cloudflare issues. */
const TOKEN_MAX = 2048;

interface SiteVerifyResponse {
  success: boolean;
  action?: string;
  'error-codes'?: string[];
}

/** Refusals that are our mistake or their outage, not the visitor's. */
const NOT_THE_VISITOR = new Set([
  'missing-input-secret',
  'invalid-input-secret',
  'bad-request',
  'internal-error',
]);

/**
 * Cloudflare Turnstile. The widget gives the browser a token, good once and
 * for five minutes; only siteverify, asked with the secret, can tell a real
 * one. The free alternative to reCAPTCHA that shows most people no puzzle and
 * sets no advertising cookie; hCaptcha has the same shape and would be a
 * second adapter.
 */
export class TurnstileHumanCheckAdapter implements HumanCheckPort {
  constructor(
    private readonly secret: string,
    private readonly url: string = TURNSTILE_VERIFY_URL,
    private readonly timeoutMs: number = TURNSTILE_TIMEOUT_MS,
  ) {}

  async verify(request: HumanCheckRequest): Promise<boolean> {
    const { token, action, clientIp } = request;
    if (!token || token.length > TOKEN_MAX) return false;
    const answer = await this.ask(token, clientIp);
    if (answer.success) return answer.action === action;
    const mistake = answer['error-codes']?.find((c) => NOT_THE_VISITOR.has(c));
    if (mistake) {
      throw new CapabilityUnavailableError('human-check', { cause: mistake });
    }
    return false;
  }

  private async ask(
    token: string,
    clientIp: string,
  ): Promise<SiteVerifyResponse> {
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          secret: this.secret,
          response: token,
          remoteip: clientIp,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      // A refusal is a JSON body, with status 400 for some of them.
      return (await res.json()) as SiteVerifyResponse;
    } catch (err) {
      throw new CapabilityUnavailableError('human-check', { cause: err });
    }
  }
}
