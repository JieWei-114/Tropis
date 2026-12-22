import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ConfirmButton } from '../ConfirmButton';

describe('ConfirmButton', () => {
  afterEach(() => vi.useRealTimers());

  it('runs only on the second click', () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton onConfirm={onConfirm}>Delete</ConfirmButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  // Reproduces the gap: an armed delete stayed armed, so a click much later
  // finished an action the user had walked away from.
  it('disarms on its own after a few seconds', () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    render(<ConfirmButton onConfirm={onConfirm}>Delete</ConfirmButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  // Reproduces the gap: the button stayed live while the delete ran, so a
  // double click sent it twice and the second got a 404.
  it('cannot be pressed while its action runs', () => {
    render(
      <ConfirmButton onConfirm={vi.fn()} pending>
        Delete
      </ConfirmButton>,
    );
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });
});
