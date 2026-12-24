import { describe, expect, it, vi, beforeEach, type Mock } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/api', () => ({
  login: vi.fn(),
  signUp: vi.fn(),
  getToken: vi.fn(() => 'token-abc'),
  startOAuthSignIn: vi.fn(),
  openOAuthStart: vi.fn(),
}));

import { env } from '../../../lib/env';
import { takePage } from '../../../lib/returnTo';
import { LoginForm } from '../components/LoginForm';
import * as grpcWeb from '../../../lib/api';

const loginMock = grpcWeb.login as Mock;
const signUpMock = grpcWeb.signUp as Mock;

describe('LoginForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    env.VITE_OAUTH_PROVIDERS = ['google', 'github'];
  });

  it('renders login mode by default and calls login on submit', async () => {
    loginMock.mockResolvedValue(undefined);
    const user = userEvent.setup();
    const onLogin = vi.fn();

    render(<LoginForm onLogin={onLogin} />);

    await user.type(screen.getByTestId('login-email'), 'alice@example.com');
    await user.type(screen.getByTestId('login-password'), 'secret123');
    const submitButton = screen
      .getAllByRole('button', { name: /sign in/i })
      .find((button) => button.getAttribute('type') === 'submit');
    expect(submitButton).toBeDefined();
    await user.click(submitButton as HTMLElement);

    expect(loginMock).toHaveBeenCalledWith('alice@example.com', 'secret123');
    expect(onLogin).toHaveBeenCalledWith('token-abc');
  });

  it('switches to register mode and shows extra fields', async () => {
    const ui = userEvent.setup();
    render(<LoginForm onLogin={vi.fn()} />);

    await ui.click(screen.getByRole('button', { name: /register/i }));

    expect(screen.getByTestId('login-name')).toBeInTheDocument();
    expect(screen.getByTestId('login-age')).toBeInTheDocument();
  });

  it('shows inline zod errors and skips the API call on invalid submit', async () => {
    const ui = userEvent.setup();
    render(<LoginForm onLogin={vi.fn()} />);

    await ui.type(screen.getByTestId('login-email'), 'not-an-email');
    await ui.type(screen.getByTestId('login-password'), 'shrt');
    const submitButton = screen
      .getAllByRole('button', { name: /sign in/i })
      .find((b) => b.getAttribute('type') === 'submit');
    await ui.click(submitButton as HTMLElement);

    // zod resolver blocks submit and surfaces accessible inline errors
    expect(
      await screen.findByText(/enter a valid email address/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/password must be at least 8 characters/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId('login-email')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByTestId('login-email')).toHaveAttribute(
      'aria-describedby',
      'login-email-error',
    );
    expect(loginMock).not.toHaveBeenCalled();
  });

  it('signs up, then login on register submit and fires onLogin', async () => {
    signUpMock.mockResolvedValue(undefined);
    loginMock.mockResolvedValue(undefined);
    const ui = userEvent.setup();
    const onLogin = vi.fn();
    render(<LoginForm onLogin={onLogin} />);

    await ui.click(screen.getByRole('button', { name: /register/i }));

    await ui.type(screen.getByTestId('login-name'), 'Alice');
    await ui.type(screen.getByTestId('login-email'), 'alice@example.com');
    await ui.type(screen.getByTestId('login-password'), 'secret123');

    const submitButton = screen
      .getAllByRole('button', { name: /create account/i })
      .find((b) => b.getAttribute('type') === 'submit');
    await ui.click(submitButton as HTMLElement);

    expect(signUpMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Alice',
        email: 'alice@example.com',
        password: 'secret123',
      }),
    );
    expect(loginMock).toHaveBeenCalledWith('alice@example.com', 'secret123');
    expect(onLogin).toHaveBeenCalledWith('token-abc');
  });

  // Reproduces the gap: after the account was created a failed auto-login
  // left the register form up, and submitting it again only answered
  // "email already exists".
  it('moves to sign-in with the email kept when login fails after registering', async () => {
    signUpMock.mockResolvedValue(undefined);
    loginMock.mockRejectedValue(new Error('Service unavailable'));
    const ui = userEvent.setup();
    const onLogin = vi.fn();
    render(<LoginForm onLogin={onLogin} />);

    await ui.click(screen.getByRole('button', { name: /register/i }));
    await ui.type(screen.getByTestId('login-name'), 'Alice');
    await ui.type(screen.getByTestId('login-email'), 'alice@example.com');
    await ui.type(screen.getByTestId('login-password'), 'secret123');
    const submit = screen
      .getAllByRole('button', { name: /create account/i })
      .find((b) => b.getAttribute('type') === 'submit');
    await ui.click(submit as HTMLElement);

    expect(onLogin).not.toHaveBeenCalled();
    expect(await screen.findByText(/account was created/i)).toBeInTheDocument();
    expect(screen.queryByTestId('login-name')).toBeNull(); // sign-in mode
    expect(screen.getByTestId('login-email')).toHaveValue('alice@example.com');
  });

  it('shows error when createUser fails during registration', async () => {
    signUpMock.mockRejectedValue(new Error('Email already taken'));
    const ui = userEvent.setup();
    render(<LoginForm onLogin={vi.fn()} />);

    await ui.click(screen.getByRole('button', { name: /register/i }));

    await ui.type(screen.getByTestId('login-name'), 'Bob');
    await ui.type(screen.getByTestId('login-email'), 'bob@example.com');
    await ui.type(screen.getByTestId('login-password'), 'pass1234');

    const submitButton = screen
      .getAllByRole('button', { name: /create account/i })
      .find((b) => b.getAttribute('type') === 'submit');
    await ui.click(submitButton as HTMLElement);

    expect(await screen.findByText(/email already taken/i)).toBeInTheDocument();
    expect(loginMock).not.toHaveBeenCalled();
  });

  it('shows an error message when login fails', async () => {
    loginMock.mockRejectedValue(new Error('Invalid credentials'));
    const user = userEvent.setup();
    render(<LoginForm onLogin={vi.fn()} />);

    await user.type(screen.getByTestId('login-email'), 'bob@example.com');
    await user.type(screen.getByTestId('login-password'), 'wrongpass');
    const submitButton = screen
      .getAllByRole('button', { name: /sign in/i })
      .find((button) => button.getAttribute('type') === 'submit');
    expect(submitButton).toBeDefined();
    await user.click(submitButton as HTMLElement);

    expect(await screen.findByText(/invalid credentials/i)).toBeInTheDocument();
  });

  // Reproduces the gap: both were always offered, and ended at a server that
  // had no credentials for them.
  it('offers only the providers that are set up', () => {
    env.VITE_OAUTH_PROVIDERS = ['github'];
    const { rerender } = render(<LoginForm onLogin={vi.fn()} />);
    expect(screen.getByTestId('oauth-github')).toBeInTheDocument();
    expect(screen.queryByTestId('oauth-google')).toBeNull();
    env.VITE_OAUTH_PROVIDERS = [];
    rerender(<LoginForm key="again" onLogin={vi.fn()} />);
    expect(screen.queryByText('or')).toBeNull();
  });

  it('keeps what was typed when the tab one is on is pressed again', async () => {
    const ui = userEvent.setup();
    render(<LoginForm onLogin={vi.fn()} />);
    await ui.type(screen.getByTestId('login-email'), 'a@b.co');
    await ui.type(screen.getByTestId('login-password'), 'secret123');
    await ui.click(screen.getAllByRole('button', { name: 'Sign in' })[0]);
    expect(screen.getByTestId('login-password')).toHaveValue('secret123');
    await ui.click(screen.getByRole('button', { name: 'Register' }));
    expect(screen.getByTestId('login-email')).toHaveValue('a@b.co');
  });

  it('starts an OAuth sign-in through the SDK with the chosen provider', async () => {
    const start = grpcWeb.startOAuthSignIn as Mock;
    start.mockRejectedValue(
      new Error('OAuth sign-in needs a secure context (https or localhost)'),
    );
    const user = userEvent.setup();
    render(<LoginForm onLogin={vi.fn()} />);

    await user.click(screen.getByTestId('oauth-github'));

    expect(start).toHaveBeenCalledWith('github');
    expect(await screen.findByTestId('login-error')).toHaveTextContent(
      /secure context/i,
    );
  });

  it('hands the provider URL to the platform and stays usable in a native shell', async () => {
    const start = grpcWeb.startOAuthSignIn as Mock;
    const open = grpcWeb.openOAuthStart as Mock;
    start.mockResolvedValue('https://api.test/api/auth/google?challenge=x');
    open.mockResolvedValue(false);
    const user = userEvent.setup();
    window.history.pushState(null, '', '/users?q=bob');
    render(<LoginForm onLogin={vi.fn()} />);

    await user.click(screen.getByTestId('oauth-google'));

    expect(open).toHaveBeenCalledWith(
      'https://api.test/api/auth/google?challenge=x',
    );
    expect(screen.getByTestId('oauth-google')).toBeEnabled();
    // Where the callback then goes on, once.
    expect(takePage()).toBe('/users?q=bob');
    expect(takePage()).toBe('/');
    window.history.pushState(null, '', '/');
  });
});
