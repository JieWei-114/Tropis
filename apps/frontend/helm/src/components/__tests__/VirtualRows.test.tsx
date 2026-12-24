import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { VirtualRows } from '../VirtualRows';

function show(count: number, onNearEnd?: () => void) {
  render(
    <VirtualRows
      label="Numbers"
      columns="1fr"
      head={['Number']}
      rows={Array.from({ length: count }, (_, i) => i)}
      rowKey={String}
      cells={(n) => [`no. ${n}`]}
      onNearEnd={onNearEnd}
    />,
  );
}

describe('VirtualRows', () => {
  it('draws a screenful of ten thousand rows, and says how many there are', () => {
    show(10_000);

    expect(screen.getAllByRole('row').length).toBeLessThan(60);
    expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '10001');
    expect(screen.getByText('no. 0')).toBeInTheDocument();
    expect(screen.queryByText('no. 9999')).not.toBeInTheDocument();
  });

  it('asks for more only when the end is near', () => {
    const far = vi.fn();
    show(10_000, far);
    expect(far).not.toHaveBeenCalled();

    const near = vi.fn();
    show(5, near);
    expect(near).toHaveBeenCalled();
  });
});
