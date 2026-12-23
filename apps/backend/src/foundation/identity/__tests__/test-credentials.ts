import { testPasswordHasher } from '../../../infrastructure/crypto/__tests__/test-password-hasher';
import type { PasswordHasherPort } from '../../../infrastructure/crypto/password-hasher.port';
import type { CredentialsRepository } from '../repositories/credentials.repository';
import { CredentialsService } from '../services/credentials.service';

interface Stored {
  passwordHash?: string;
  provider?: string;
  providerId?: string;
  deleted?: boolean;
}

/** The real CredentialsService over a map, keyed by user id. */
export function testCredentials(
  passwords: PasswordHasherPort = testPasswordHasher(),
) {
  const accounts = new Map<string, Stored>();
  const live = (id: string) => {
    const found = accounts.get(id);
    return found?.deleted ? undefined : found;
  };
  const repository = {
    create: jest.fn((_t: string, id: string, credentials: Stored) => {
      accounts.set(id, { ...credentials });
      return Promise.resolve();
    }),
    findPasswordHash: jest.fn((_t: string, id: string) =>
      Promise.resolve(live(id)?.passwordHash || null),
    ),
    findUserIdByProvider: jest.fn(
      (_t: string, provider: string, providerId: string) =>
        Promise.resolve(
          [...accounts].find(
            ([id, a]) =>
              live(id) &&
              a.provider === provider &&
              a.providerId === providerId,
          )?.[0] ?? null,
        ),
    ),
    setPasswordHash: jest.fn((_t: string, id: string, passwordHash: string) => {
      accounts.set(id, { ...accounts.get(id), passwordHash });
      return Promise.resolve();
    }),
    replacePasswordHash: jest.fn(
      (_t: string, id: string, from: string, to: string) => {
        const found = live(id);
        if (found?.passwordHash === from) found.passwordHash = to;
        return Promise.resolve();
      },
    ),
    markDeleted: jest.fn((_t: string, id: string) => {
      const found = accounts.get(id);
      if (found) found.deleted = true;
      return Promise.resolve();
    }),
    purge: jest.fn((_t: string, id: string) => {
      accounts.delete(id);
      return Promise.resolve();
    }),
  };
  const service = new CredentialsService(
    repository as unknown as CredentialsRepository,
    passwords,
  );
  return { service, repository, accounts, passwords };
}
