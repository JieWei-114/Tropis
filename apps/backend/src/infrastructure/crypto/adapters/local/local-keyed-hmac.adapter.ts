import { createHmac, hkdfSync, timingSafeEqual } from 'crypto';
import type { HmacPurpose, KeyedHmacPort } from '../../keyed-hmac.port';

/** HMAC-SHA256 with per-purpose keys derived (HKDF) from AUTH_HMAC_KEY. */
export class LocalKeyedHmac implements KeyedHmacPort {
  private readonly derived = new Map<string, Buffer>();

  constructor(
    private readonly current: string,
    /** The key before the last rotation, while values made with it live. */
    private readonly previous?: string,
  ) {}

  tag(purpose: HmacPurpose, data: string): Promise<string> {
    return Promise.resolve(this.compute(this.current, purpose, data));
  }

  verify(purpose: HmacPurpose, data: string, tag: string): Promise<boolean> {
    const given = Buffer.from(tag, 'utf8');
    const valid = [this.current, this.previous].some((master) => {
      if (!master) return false;
      const expected = Buffer.from(this.compute(master, purpose, data), 'utf8');
      return (
        given.length === expected.length && timingSafeEqual(given, expected)
      );
    });
    return Promise.resolve(valid);
  }

  private compute(master: string, purpose: HmacPurpose, data: string): string {
    const id = `${master}\0${purpose}`;
    let key = this.derived.get(id);
    if (!key) {
      key = Buffer.from(
        hkdfSync('sha256', master, '', `tropis/${purpose}/v1`, 32),
      );
      this.derived.set(id, key);
    }
    return createHmac('sha256', key).update(data).digest('base64url');
  }
}
