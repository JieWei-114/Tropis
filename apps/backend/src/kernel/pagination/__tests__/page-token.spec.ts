import {
  decodeOffsetPageToken,
  decodePageToken,
  encodeKeysetPageToken,
  encodeOffsetPageToken,
  resolvePageSize,
} from '../page-token';

describe('page tokens', () => {
  it('round-trip an offset, url-safe', () => {
    for (const offset of [0, 1, 20, 99999]) {
      const token = encodeOffsetPageToken(offset);
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeOffsetPageToken(token)).toBe(offset);
      expect(decodePageToken(token)).toEqual({ offset });
    }
  });

  it('round-trip a keyset position, url-safe', () => {
    const position = { after: '6650a1f2c3d4e5f601234567', served: 40 };
    const token = encodeKeysetPageToken(position);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodePageToken(token)).toEqual({ keyset: position });
  });

  it('read no token as the first page', () => {
    expect(decodeOffsetPageToken('')).toBe(0);
    expect(decodePageToken('')).toEqual({ offset: 0 });
  });

  it('refuse what the server did not issue', () => {
    for (const token of ['not a token', btoa('x:5'), btoa('o:-1')]) {
      expect(decodeOffsetPageToken(token)).toBeUndefined();
    }
    for (const token of [btoa('k:x:abc'), btoa('k:1:a b'), '%%%']) {
      expect(decodePageToken(token)).toBeUndefined();
    }
    expect(() => encodeOffsetPageToken(-1)).toThrow(RangeError);
    expect(() => encodeKeysetPageToken({ after: 'a/b', served: 0 })).toThrow(
      RangeError,
    );
    expect(() => encodeKeysetPageToken({ after: 'a', served: -1 })).toThrow(
      RangeError,
    );
  });

  it('clamp page sizes', () => {
    expect(resolvePageSize(0)).toBe(20);
    expect(resolvePageSize(undefined, 5)).toBe(5);
    expect(resolvePageSize(500)).toBe(100);
    expect(resolvePageSize(7, 20, 50)).toBe(7);
    expect(resolvePageSize(-3, 10, 50)).toBe(10);
  });
});
