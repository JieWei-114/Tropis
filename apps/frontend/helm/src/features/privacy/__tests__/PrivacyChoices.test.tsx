import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const button = (name: RegExp) => screen.queryByRole('button', { name });

/** The page as someone loads it: the choice is read once, at start. */
async function load() {
  vi.resetModules();
  const { PrivacyChoices } = await import('../index');
  const { trackingConsent } = await import('../../../lib/tracking');
  const view = render(<PrivacyChoices />);
  return { ...view, trackingConsent };
}

describe('PrivacyChoices', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'globalPrivacyControl');
  });

  it('asks once, and can be asked again to withdraw', async () => {
    const first = await load();
    expect(first.trackingConsent.get().allowed).toBe(false);
    await userEvent.click(button(/^allow$/i)!);
    expect(first.trackingConsent.get().allowed).toBe(true);
    expect(button(/^allow$/i)).toBeNull();
    first.unmount();

    const { trackingConsent } = await load();
    expect(button(/^allow$/i)).toBeNull();
    await userEvent.click(button(/privacy choices/i)!);
    await userEvent.click(button(/^decline$/i)!);
    expect(trackingConsent.get().allowed).toBe(false);
  });

  it('does not ask someone whose browser already refuses', async () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', {
      value: true,
      configurable: true,
    });
    await load();
    expect(button(/^allow$/i)).toBeNull();
    await userEvent.click(button(/privacy choices/i)!);
    expect(screen.getByText(/asks sites not to track/i)).toBeInTheDocument();
    expect(button(/^allow$/i)).toBeNull();
  });
});
