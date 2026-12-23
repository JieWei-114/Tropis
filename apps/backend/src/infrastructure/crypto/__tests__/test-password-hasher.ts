import type { PasswordHasherPort } from '../password-hasher.port';
import { LocalPasswordHasher } from '../adapters/local/local-password-hasher.adapter';

/** The real hasher, its calls recorded. */
export function testPasswordHasher(): jest.Mocked<PasswordHasherPort> {
  const real = new LocalPasswordHasher();
  return {
    hash: jest.fn((password: string) => real.hash(password)),
    verify: jest.fn((password: string, hash: string | null) =>
      real.verify(password, hash),
    ),
  };
}
