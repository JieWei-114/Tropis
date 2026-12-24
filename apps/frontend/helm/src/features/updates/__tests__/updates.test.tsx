import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  platform: vi.fn(() => 'web'),
  checkForUpdate: vi.fn(),
  installUpdate: vi.fn(),
}));
vi.mock('../../../lib/native', () => native);

import '../../../lib/i18n';
import { client, useTooOld } from '../../../lib/appUpdate';
import { UpdateNotice, UpdateRequired } from '..';

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

function App() {
  return useTooOld() ? <UpdateRequired /> : <p>pages</p>;
}

describe('a version the server refused', () => {
  it('replaces the pages, and a reload gets past the service worker', async () => {
    const unregister = vi.fn().mockResolvedValue(true);
    const reload = vi.fn(() => expect(unregister).toHaveBeenCalled());
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistrations: () => Promise.resolve([{ unregister }]),
      },
    });
    vi.stubGlobal('location', { ...window.location, reload });
    render(<App />);
    expect(screen.getByText('pages')).toBeInTheDocument();

    act(() => client.onTooOld?.());

    expect(screen.queryByText('pages')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /new version/i }));
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it('installs on the desktop, and says so when it could not', async () => {
    native.platform.mockReturnValue('desktop');
    native.installUpdate.mockRejectedValue(new Error('offline'));
    render(<UpdateRequired />);
    fireEvent.click(screen.getByRole('button', { name: /restart/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/try again/i);
    expect(screen.getByRole('button', { name: /restart/i })).toBeEnabled();
  });
});

describe('a newer desktop version', () => {
  it('is offered, never installed unasked, and can wait', async () => {
    native.platform.mockReturnValue('desktop');
    native.checkForUpdate.mockResolvedValue('1.2.0');
    render(<UpdateNotice />);
    expect(await screen.findByRole('status')).toHaveTextContent('1.2.0');
    expect(native.installUpdate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('is not looked for in a browser', () => {
    native.platform.mockReturnValue('web');
    render(<UpdateNotice />);
    expect(native.checkForUpdate).not.toHaveBeenCalled();
  });
});
