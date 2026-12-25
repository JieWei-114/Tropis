import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { en } from '@/lib/messages/en';
import { PollForm } from '../components/PollForm';
import { answerPoll } from '../server/answer';

vi.mock('../server/answer', () => ({ answerPoll: vi.fn() }));

const choose = () => {
  const option = screen.getByLabelText<HTMLInputElement>(
    en.poll.options.alerts,
  );
  fireEvent.click(option);
  return option;
};
const send = () =>
  fireEvent.submit(screen.getByRole('button').closest('form')!);

beforeEach(() => vi.mocked(answerPoll).mockReset());

// React empties a form once its action has run.
it('keeps the choice when the answer could not be sent', async () => {
  vi.mocked(answerPoll).mockResolvedValue('failed');
  render(<PollForm texts={en.poll} />);
  const option = choose();
  send();
  await screen.findByText(en.poll.failed);
  expect(option.checked).toBe(true);
  expect(vi.mocked(answerPoll).mock.calls[0][1].get('choice')).toBe('alerts');
});

it('says thanks in the element a screen reader already follows', async () => {
  vi.mocked(answerPoll).mockResolvedValue('done');
  render(<PollForm texts={en.poll} />);
  const status = screen.getByRole('status');
  choose();
  send();
  await waitFor(() => expect(status).toHaveTextContent(en.poll.done));
  expect(screen.queryByRole('button')).toBeNull();
  // moved in an effect, which may run after the text is there
  await waitFor(() => expect(document.activeElement).toBe(status));
});
