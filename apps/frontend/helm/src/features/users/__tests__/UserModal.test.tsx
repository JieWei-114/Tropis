import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UserModal } from '../components/UserModal';
import { useAuthStore } from '../../../state/zustand/authStore';

const alice = {
  id: 'user-1',
  name: 'Alice',
  email: 'alice@example.com',
  age: 28,
  status: 'active' as const,
  loginCount: 5,
  roles: ['member'],
  createdAt: null,
  updatedAt: null,
};

describe('UserModal', () => {
  beforeEach(() => {
    useAuthStore.setState({ userId: 'user-1' });
  });

  // Reproduces the gap: the modal never sent currentPassword, so changing
  // your own password always failed and each try counted as a failed login.
  it('asks for the current password before changing your own password', async () => {
    const ui = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<UserModal user={alice} onClose={vi.fn()} onSave={onSave} />);

    await ui.type(screen.getByTestId('user-password'), 'new-password-1');
    await ui.click(screen.getByRole('button', { name: /save/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/enter your current password/i),
    ).toBeInTheDocument();

    await ui.type(screen.getByTestId('user-current-password'), 'old-password');
    await ui.click(screen.getByRole('button', { name: /save/i }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        password: 'new-password-1',
        currentPassword: 'old-password',
      }),
      'PUT',
    );
  });

  it('saves your own name without the current password', async () => {
    const ui = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<UserModal user={alice} onClose={vi.fn()} onSave={onSave} />);

    await ui.clear(screen.getByTestId('user-name'));
    await ui.type(screen.getByTestId('user-name'), 'Alicia');
    await ui.click(screen.getByRole('button', { name: /save/i }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('currentPassword');
  });

  // Reproduces the gap: the 0 the server answers for no age was put into the
  // field, which takes 1 to 120, so nobody without an age could be edited.
  it('takes back someone without an age as they are', async () => {
    const ui = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <UserModal
        user={{ ...alice, age: 0 }}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );
    await ui.click(screen.getByRole('button', { name: /save/i }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  // Reproduces the gap: closed while saving, it took the answer with it, and
  // a save that then failed was told to nobody.
  it('stays open until the save has an answer', async () => {
    const ui = userEvent.setup();
    const onClose = vi.fn();
    let answer = () => {};
    const onSave = () => new Promise<void>((resolve) => (answer = resolve));
    render(<UserModal user={alice} onClose={onClose} onSave={onSave} />);
    await ui.click(screen.getByRole('button', { name: /save/i }));

    await ui.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();

    answer();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('does not ask an admin editing someone else for a password', async () => {
    useAuthStore.setState({ userId: 'admin-9' });
    const ui = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<UserModal user={alice} onClose={vi.fn()} onSave={onSave} />);

    expect(screen.queryByTestId('user-current-password')).toBeNull();
    await ui.type(screen.getByTestId('user-password'), 'new-password-1');
    await ui.click(screen.getByRole('button', { name: /save/i }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
