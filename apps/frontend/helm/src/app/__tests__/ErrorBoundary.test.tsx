import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { ErrorBoundary } from '../../features/errors';
import { RouteErrorBoundary } from '../RouteErrorBoundary';

const track = vi.hoisted(() => vi.fn());
vi.mock('../../lib/tracking', () => ({ tracker: { track } }));

function Boom({ error }: { error: Error }): never {
  throw error;
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    // React logs every caught render error; keep the test output readable.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('replaces only the crashed panel and keeps its neighbours', () => {
    render(
      <>
        <ErrorBoundary name="chart.events" variant="panel">
          <Boom error={new Error('bad data')} />
        </ErrorBoundary>
        <p>live feed</p>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      /this panel could not be shown/i,
    );
    expect(screen.getByText('live feed')).toBeInTheDocument();
  });

  it('reports where it crashed, without the message', () => {
    render(
      <ErrorBoundary name="chart.events" variant="panel">
        <Boom error={new TypeError('alice@example.com is not valid')} />
      </ErrorBoundary>,
    );
    expect(track).toHaveBeenCalledWith('ui.error', {
      boundary: 'chart.events',
      route: '/',
      errorName: 'TypeError',
      chunkLoad: false,
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain('alice@example.com');
  });

  it('offers a reload when a lazy chunk failed to load', () => {
    render(
      <ErrorBoundary name="route">
        <Boom
          error={
            new TypeError(
              'Failed to fetch dynamically imported module: /assets/Users.js',
            )
          }
        />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('button', { name: /reload/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  // Reproduces the gap: the route boundary kept its error across navigation,
  // so after one page crashed every route showed the fallback.
  it('clears a crashed page once the user navigates away', async () => {
    function Nav() {
      const navigate = useNavigate();
      return <button onClick={() => void navigate('/b')}>go to b</button>;
    }
    const ui = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/a']}>
        <Nav />
        <RouteErrorBoundary>
          <Routes>
            <Route path="/a" element={<Boom error={new Error('broken')} />} />
            <Route path="/b" element={<p>page b</p>} />
          </Routes>
        </RouteErrorBoundary>
      </MemoryRouter>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await ui.click(screen.getByRole('button', { name: 'go to b' }));
    expect(screen.getByText('page b')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
