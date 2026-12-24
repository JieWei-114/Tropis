import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { Toasts } from '../Toasts';

describe('Toasts', () => {
  // Reproduces the gap: every toast was role="alert", so a routine "saved"
  // interrupted a screen reader as loudly as a failure.
  it('interrupts only for errors', () => {
    render(
      <Toasts
        onDismiss={vi.fn()}
        toasts={[
          { id: '1', type: 'success', title: 'User created' },
          { id: '2', type: 'error', title: 'Create failed' },
        ]}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('User created');
    expect(screen.getByRole('alert')).toHaveTextContent('Create failed');
  });

  // Reproduces the gap: the region came and went with its toasts, and a
  // screen reader does not hear what a region already held when it arrived.
  it('has both regions before there is anything to say', () => {
    render(<Toasts toasts={[]} onDismiss={vi.fn()} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it('takes away what went well by itself, and keeps an error', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <Toasts
        onDismiss={onDismiss}
        toasts={[
          { id: 'ok', type: 'success', title: 'Saved' },
          { id: 'bad', type: 'error', title: 'Not saved' },
        ]}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    vi.useRealTimers();
    expect(onDismiss.mock.calls).toEqual([['ok']]);
  });

  it('shows a long message whole instead of cutting it off', () => {
    const message = 'x'.repeat(300);
    render(
      <Toasts
        onDismiss={vi.fn()}
        toasts={[{ id: '1', type: 'error', title: 'Failed', message }]}
      />,
    );
    expect(screen.getByText(message)).not.toHaveClass('truncate');
  });
});
