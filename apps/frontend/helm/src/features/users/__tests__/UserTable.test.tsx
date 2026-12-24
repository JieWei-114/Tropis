import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UserTable } from '../components/UserTable';
import { useAuthStore } from '../../../state/zustand/authStore';
import { usePresenceStore } from '../../../state/zustand/presenceStore';

describe('UserTable', () => {
  beforeEach(() => {
    useAuthStore.setState({ userId: 'someone-else' });
  });

  const user = {
    id: 'user-1',
    name: 'Alice',
    email: 'alice@example.com',
    age: 28,
    status: 'active' as const,
    loginCount: 5,
    roles: ['viewer'],
  };

  it('renders users and shows empty state when no rows exist', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();

    const { rerender } = render(
      <UserTable users={[]} onEdit={onEdit} onDelete={onDelete} />,
    );

    expect(screen.getByText(/nobody matches/i)).toBeInTheDocument();

    rerender(<UserTable users={[user]} onEdit={onEdit} onDelete={onDelete} />);

    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('alice@example.com')).toBeInTheDocument();
    // status renders as a Badge
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
  });

  it('draws only the rows near the screen when there are thousands', () => {
    const many = Array.from({ length: 3_000 }, (_, i) => ({
      ...user,
      id: `user-${i}`,
      name: `Person ${i}`,
    }));

    // Counts what is ever drawn: all of them once, then a few, is slow too.
    const drawn = vi.spyOn(document, 'createElement');
    render(<UserTable users={many} onEdit={vi.fn()} onDelete={vi.fn()} />);

    expect(screen.getByText('Person 0')).toBeInTheDocument();
    expect(screen.getAllByRole('row').length).toBeLessThan(80);
    expect(
      drawn.mock.calls.filter(([tag]) => tag === 'tr').length,
    ).toBeLessThan(80);
    drawn.mockRestore();
    expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '3001');
  });

  it('marks who is online, and nobody while that is not known', () => {
    const others = [user, { ...user, id: 'user-2', name: 'Bob' }];
    usePresenceStore.setState({ online: new Map([['user-2', 'away']]) });
    render(<UserTable users={others} onEdit={vi.fn()} onDelete={vi.fn()} />);
    const marks = () => screen.queryAllByRole('img').map((e) => e.title);
    expect(marks()).toEqual(['Away']);
    act(() => usePresenceStore.setState({ online: null }));
    expect(marks()).toEqual([]);
  });

  it('requires delete confirmation before calling onDelete', async () => {
    const ui = userEvent.setup();
    const onEdit = vi.fn();
    const onDelete = vi.fn();

    render(<UserTable users={[user]} onEdit={onEdit} onDelete={onDelete} />);

    await ui.click(screen.getByRole('button', { name: /delete/i }));
    expect(
      screen.getByRole('button', { name: /confirm/i }),
    ).toBeInTheDocument();

    await ui.click(screen.getByRole('button', { name: /confirm/i }));
    expect(onDelete).toHaveBeenCalledWith(user);
  });

  // Reproduces the gap: the optimistic row had a live Delete button, which
  // sent a delete for an id the server never had.
  it('disables every action on a row still being created', () => {
    render(
      <UserTable
        users={[{ ...user, id: 'pending:1' }]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onFindSimilar={vi.fn()}
      />,
    );
    for (const name of [/^edit$/i, /similar/i, /delete/i]) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  // Reproduces the gap: picking a role applied it at once, replacing every
  // role the user had, with no chance to take it back.
  it('applies a role change only once it is confirmed', async () => {
    const ui = userEvent.setup();
    const onChangeRole = vi.fn();
    render(
      <UserTable
        users={[user]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        canManageRoles
        onChangeRole={onChangeRole}
      />,
    );
    await ui.selectOptions(screen.getByLabelText(/role/i), 'editor');
    expect(onChangeRole).not.toHaveBeenCalled();
    await ui.click(screen.getByRole('button', { name: /confirm/i }));
    expect(onChangeRole).toHaveBeenCalledWith(user, 'editor');
  });

  // Reproduces the gap: an admin could remove their own admin role without
  // any warning and lock themselves out of user management.
  it('warns an admin who is about to demote themselves', async () => {
    useAuthStore.setState({ userId: user.id });
    const ui = userEvent.setup();
    render(
      <UserTable
        users={[{ ...user, roles: ['admin'] }]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        canManageRoles
        onChangeRole={vi.fn()}
      />,
    );
    await ui.selectOptions(screen.getByLabelText(/role/i), 'viewer');
    expect(screen.getByRole('alert')).toHaveTextContent(/your own admin role/i);
  });

  // Setting a role replaces them all, so a role the list cannot offer must
  // not look like an empty choice.
  it.each([
    [['operator'], 'Operator'],
    [['admin', 'editor'], 'Admin, Editor'],
  ])('shows %j as text, with no selector', (roles, shown) => {
    render(
      <UserTable
        users={[{ ...user, roles }]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        canManageRoles
      />,
    );
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});
