import {
  PostgresCredentialRotation,
  RENEW_RETRY_MS,
  resolvePostgresCredentials,
} from '../adapters/postgres/postgres-credentials';

const STATIC = { username: 'tropis', password: 'static' };

describe('resolvePostgresCredentials', () => {
  it('uses the static credentials without asking Vault', async () => {
    const lease = jest.fn();
    await expect(
      resolvePostgresCredentials('static', STATIC, lease),
    ).resolves.toBe(STATIC);
    expect(lease).not.toHaveBeenCalled();
  });

  it('fails boot instead of falling back when Vault issues nothing', async () => {
    // The pool used to fall back to the static user silently.
    await expect(
      resolvePostgresCredentials('vault', STATIC, () => Promise.resolve(null)),
    ).rejects.toThrow(/POSTGRES_CREDENTIALS=vault/);
  });

  it('uses the leased credentials', async () => {
    const leased = {
      username: 'v-1',
      password: 'p',
      leaseDurationSeconds: 3600,
    };
    await expect(
      resolvePostgresCredentials('vault', STATIC, () =>
        Promise.resolve(leased),
      ),
    ).resolves.toBe(leased);
  });
});

describe('PostgresCredentialRotation', () => {
  afterEach(() => jest.useRealTimers());

  it('swaps the credentials new connections use, before a third of the lease', async () => {
    // Arrange
    jest.useFakeTimers();
    const pool = { options: { user: 'v-1', password: 'p1' } };
    const lease = jest.fn().mockResolvedValue({
      username: 'v-2',
      password: 'p2',
      leaseDurationSeconds: 3600,
    });
    const rotation = new PostgresCredentialRotation(pool, lease);

    // Act
    rotation.start(3600);
    await jest.advanceTimersByTimeAsync(1_199_000);
    const before = { ...pool.options };
    await jest.advanceTimersByTimeAsync(1_000);

    // Assert
    expect(before).toEqual({ user: 'v-1', password: 'p1' });
    expect(pool.options).toEqual({ user: 'v-2', password: 'p2' });
    rotation.stop();
  });

  it('keeps the old credentials and retries when a renewal fails', async () => {
    const pool = { options: { user: 'v-1', password: 'p1' } };
    const rotation = new PostgresCredentialRotation(pool, () =>
      Promise.reject(new Error('vault down')),
    );
    await expect(rotation.renew()).resolves.toBe(RENEW_RETRY_MS);
    expect(pool.options.user).toBe('v-1');
  });
});
