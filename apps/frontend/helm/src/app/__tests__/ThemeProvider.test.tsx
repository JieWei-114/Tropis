import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ThemeProvider, useTheme } from '../ThemeProvider';

function Probe() {
  const { theme, setTheme } = useTheme();
  return (
    <button type="button" onClick={() => setTheme('dark')}>
      {theme}
    </button>
  );
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    document.head.innerHTML = '<meta name="theme-color" content="#f2ecdf" />';
    document.documentElement.classList.remove('dark');
  });
  afterEach(() => vi.restoreAllMocks());

  // Reproduces the gap: with storage blocked, reading the theme threw above
  // every error boundary and the whole console rendered blank.
  it('falls back to light, and still switches, when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByRole('button')).toHaveTextContent('light');

    act(() => screen.getByRole('button').click());
    expect(screen.getByRole('button')).toHaveTextContent('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  // Reproduces the gap: theme-color was a fixed dark value whatever the
  // theme, so the light console sat under a dark browser bar.
  it('keeps the browser theme-color on the active theme’s background', () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    const meta = () =>
      document
        .querySelector('meta[name="theme-color"]')!
        .getAttribute('content');
    expect(meta()).toBe('#f2ecdf');
    act(() => screen.getByRole('button').click());
    expect(meta()).toBe('#201c16');
  });
});
