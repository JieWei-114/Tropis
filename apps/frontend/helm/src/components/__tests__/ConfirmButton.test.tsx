import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ConfirmButton } from '../ConfirmButton';

describe('ConfirmButton', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const wait = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  // Reproduces the gap: a double click was both clicks, and deleted at once.
  it('runs only on the second click, and a double click is one', () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton onConfirm={onConfirm}>Delete</ConfirmButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    wait(200);
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    expect(onConfirm).not.toHaveBeenCalled();
    wait(400);
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  // Reproduces the gap: an armed delete stayed armed, so a click much later
  // finished an action the user had walked away from.
  it('disarms on its own after a few seconds, or when the focus leaves', () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton onConfirm={onConfirm}>Delete</ConfirmButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    wait(8000);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.blur(screen.getByRole('button', { name: /confirm/i }));
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  // Reproduces the gap: the button stayed live while the delete ran, so a
  // double click sent it twice and the second got a 404. Not `disabled`: that
  // throws the focus of a keyboard back to the top of the page.
  it('cannot be pressed while its action runs, and keeps the focus', () => {
    render(
      <ConfirmButton onConfirm={vi.fn()} pending>
        Delete
      </ConfirmButton>,
    );
    const button = screen.getByRole('button', { name: 'Delete' });
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveTextContent('Delete');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
  });
});
