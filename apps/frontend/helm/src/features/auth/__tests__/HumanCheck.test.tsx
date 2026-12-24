import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { signUp, login } = vi.hoisted(() => ({
  signUp: vi.fn(),
  login: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({
  login,
  signUp,
  getToken: () => 'token-abc',
  startOAuthSignIn: vi.fn(),
  openOAuthStart: vi.fn(),
}));
vi.mock('../../../lib/env', async (original) => {
  const { env } = await original<typeof import('../../../lib/env')>();
  return { env: { ...env, VITE_TURNSTILE_SITE_KEY: 'site-key' } };
});

type Options = {
  sitekey: string;
  action: string;
  callback: (token: string) => void;
};

describe('sign-up with a human check', () => {
  const widgets: Options[] = [];

  beforeEach(() => {
    widgets.length = 0;
    vi.resetModules();
    signUp.mockReset();
    login.mockReset();
    // The script "loads" as soon as it is added.
    vi.spyOn(document.head, 'appendChild').mockImplementation((node) => {
      (window as { turnstile?: unknown }).turnstile = {
        render: (_el: HTMLElement, options: Options) =>
          String(widgets.push(options)),
        remove: vi.fn(),
      };
      queueMicrotask(() =>
        (node as HTMLScriptElement).onload?.(new Event('load')),
      );
      return node;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as { turnstile?: unknown }).turnstile;
  });

  it('waits for the token, sends it, and asks for a new one after a refusal', async () => {
    // Arrange
    const { LoginForm } = await import('../components/LoginForm');
    const ui = userEvent.setup();
    render(<LoginForm onLogin={vi.fn()} />);
    expect(screen.queryByTestId('human-check')).toBeNull(); // not to sign in
    await ui.click(screen.getByRole('button', { name: /register/i }));
    await ui.type(screen.getByTestId('login-name'), 'Alice');
    await ui.type(screen.getByTestId('login-email'), 'alice@example.com');
    await ui.type(screen.getByTestId('login-password'), 'secret123');
    const submit = screen
      .getAllByRole('button', { name: /create account/i })
      .find((b) => b.getAttribute('type') === 'submit') as HTMLElement;
    await vi.waitFor(() => expect(widgets).toHaveLength(1));
    expect(submit).toBeDisabled();
    expect(widgets[0]).toMatchObject({
      sitekey: 'site-key',
      action: 'sign_up',
    });
    signUp.mockRejectedValue(new Error('Email already taken'));

    // Act
    act(() => widgets[0].callback('solved-1'));
    await ui.click(submit);

    // Assert: the used token is gone, and a second widget is up.
    expect(signUp).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'alice@example.com' }),
      { humanCheckToken: 'solved-1' },
    );
    await vi.waitFor(() => expect(widgets).toHaveLength(2));
    expect(submit).toBeDisabled();
  });
});
