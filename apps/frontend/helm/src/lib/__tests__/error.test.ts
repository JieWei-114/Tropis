import { describe, expect, it } from 'vitest';
import i18n from 'i18next';
import { ApiRequestError, ConnectError, NetworkError } from '@tropis/sdk';
import { errorMessage, parseApiError } from '../error';
import { i18nReady } from '../i18n';

describe('errorMessage', () => {
  it('adds the trace id to an unexpected error, so a report can be found', () => {
    const err = new ApiRequestError(500, undefined, 'abc123');
    expect(errorMessage(err)).toMatch(/\(trace abc123\)$/);
  });

  it('leaves an expected error as its own explanation', () => {
    const err = new ApiRequestError(404, undefined, 'abc123');
    expect(errorMessage(err)).not.toContain('abc123');
  });

  // Reproduces the gap: the Chinese console said why something failed in the
  // server's English.
  it('says it in the language of the console, by its code', async () => {
    await i18nReady;
    await i18n.changeLanguage('zh');
    try {
      const refused = new ApiRequestError(409, {
        type: 'x',
        title: 'The last admin of a tenant cannot be removed.',
        status: 409,
        code: 'USER_LAST_ADMIN',
      });
      expect(errorMessage(refused)).toContain('最后一位管理员');
      expect(errorMessage(new NetworkError('offline'))).toContain('连不到');
      // What the server says about a precondition is more than a code can.
      const specific = new ApiRequestError(409, {
        type: 'x',
        title: 'Not enough points: 5 left',
        status: 409,
        code: 'FAILED_PRECONDITION',
      });
      expect(errorMessage(specific)).toBe('Not enough points: 5 left');
      expect(errorMessage(new Error('自己的话'))).toBe('自己的话');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  // Reproduces the gap: offline, a form said the server had a problem.
  it('knows an RPC call that never got out from a failing server', () => {
    const err = ConnectError.from(new TypeError('Load failed'));
    expect(parseApiError(err)).toMatchObject({
      isNetwork: true,
      retryable: true,
    });
  });

  // Why every screen goes through it: a raw RPC error message reads like
  // "[unauthenticated] …".
  it('never shows the transport prefix of an RPC error', async () => {
    const { ConnectError, Code } = await import('@tropis/sdk');
    const err = new ConnectError('token expired', Code.Unauthenticated);
    expect(errorMessage(err)).not.toMatch(/^\[unauthenticated\]/);
  });
});
