import { describe, expect, it } from 'vitest';
import { createSseParser } from '../sse-parser';

const framesOf = (pieces: string[]) => {
  const frames: [string | undefined, string | undefined][] = [];
  const parse = createSseParser((id, data) => frames.push([id, data]));
  pieces.forEach(parse);
  return frames;
};

describe('createSseParser', () => {
  const stream =
    ': hello\nid: 1\ndata: {"a":1}\n\nid: 2\n\r\nevent: x\r\ndata: one\r\ndata:two\r\n\r\n';
  const frames = [
    ['1', '{"a":1}'],
    ['2', undefined],
    [undefined, 'one\ntwo'],
  ];

  it('reads the same frames however the text is cut', () => {
    expect(framesOf([stream])).toEqual(frames);
    expect(framesOf([...stream])).toEqual(frames);
    for (let at = 1; at < stream.length; at++) {
      expect(framesOf([stream.slice(0, at), stream.slice(at)])).toEqual(frames);
    }
  });

  it('holds back a frame that has not ended', () => {
    expect(framesOf(['id: 1\ndata: half'])).toEqual([]);
  });
});
