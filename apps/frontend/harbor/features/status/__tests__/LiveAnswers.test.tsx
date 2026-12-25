import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { en } from '@/lib/messages/en';
import { LiveAnswers } from '../components/LiveAnswers';

const { live } = en.status;

/** The browser's EventSource, told by the test what happens to it. */
class FakeSource extends EventTarget {
  static readonly CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 1;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  close = vi.fn();
  constructor() {
    super();
    FakeSource.all.push(this);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSource.all = [];
  vi.stubGlobal('EventSource', FakeSource);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Any refusal read as "many people are watching", and was never tried again.
it('tries again after a refusal, without giving a reason it does not know', () => {
  render(<LiveAnswers texts={live} />);
  act(() => {
    FakeSource.all[0].readyState = FakeSource.CLOSED;
    FakeSource.all[0].onerror?.();
  });
  expect(screen.getByText(live.reconnecting)).toBeInTheDocument();

  act(() => vi.advanceTimersByTime(10_000));
  act(() => FakeSource.all[1].onmessage?.({ data: '{"id":1,"ms":12}' }));
  expect(screen.getByText('12 ms', { selector: 'strong' })).toBeInTheDocument();
});

it('says it is full only when the server says so', () => {
  render(<LiveAnswers texts={live} />);
  const [source] = FakeSource.all;
  act(() => {
    source.dispatchEvent(new Event('full'));
    source.onerror?.();
  });
  expect(screen.getByText(live.full)).toBeInTheDocument();
});

// A new connection after a refusal is sent what was shown already.
it('draws each answer once, over a refusal too', () => {
  const { container } = render(<LiveAnswers texts={live} />);
  const say = (source: FakeSource, id: number) =>
    act(() => source.onmessage?.({ data: `{"id":${id},"ms":12}` }));
  say(FakeSource.all[0], 1);
  say(FakeSource.all[0], 2);
  act(() => {
    FakeSource.all[0].readyState = FakeSource.CLOSED;
    FakeSource.all[0].onerror?.();
  });
  act(() => vi.advanceTimersByTime(10_000));
  for (const id of [1, 2, 3]) say(FakeSource.all[1], id);

  expect(container.querySelectorAll('rect')).toHaveLength(3);
});
