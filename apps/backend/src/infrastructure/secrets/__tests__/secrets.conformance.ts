import {
  uniqueId,
  type ConformanceTarget,
} from '../../capability/__tests__/conformance-helpers';
import type { SecretsPort } from '../secrets.port';

/** A secret the live target was seeded with before make() resolves. */
export interface SeededSecret {
  path: string;
  key: string;
  value: string;
}

export interface SecretsConformanceTargets {
  live: ConformanceTarget<SecretsPort> & {
    seeded: SeededSecret;
  };
  /** A port whose backing store cannot be reached, when the adapter has one. */
  unreachable?: ConformanceTarget<SecretsPort>;
}

/**
 * Behaviour every SecretsPort adapter must share: a seeded secret reads
 * back, anything absent resolves null, and a store that cannot answer reports
 * down and resolves null everywhere instead of throwing.
 */
export function describeSecretsPort(
  adapter: string,
  targets: SecretsConformanceTargets,
): void {
  describe(`SecretsPort conformance: ${adapter}`, () => {
    const live = targets.live;

    describe('with a reachable store', () => {
      let secrets: SecretsPort;

      beforeAll(async () => {
        secrets = await live.make();
      });

      afterAll(async () => {
        await live.teardown?.(secrets);
      });

      it('reports up', async () => {
        expect((await secrets.health()).status).toBe('up');
      });

      it('reads a seeded secret', async () => {
        await expect(
          secrets.getSecret(live.seeded.path, live.seeded.key),
        ).resolves.toBe(live.seeded.value);
      });

      it('resolves null for a missing key', async () => {
        await expect(
          secrets.getSecret(live.seeded.path, `MISSING_${uniqueId()}`),
        ).resolves.toBeNull();
      });

      it('resolves null when no dynamic database credentials are issued', async () => {
        await expect(
          secrets.getDynamicDbCredentials(`no-such-role-${uniqueId()}`),
        ).resolves.toBeNull();
      });
    });

    const unreachable = targets.unreachable;
    if (unreachable) {
      describe('with an unreachable store', () => {
        let secrets: SecretsPort;

        beforeAll(async () => {
          secrets = await unreachable.make();
        });

        afterAll(async () => {
          await unreachable.teardown?.(secrets);
        });

        it('reports down', async () => {
          expect((await secrets.health()).status).toBe('down');
        });

        it('resolves null everywhere instead of throwing', async () => {
          await expect(
            secrets.getSecret(live.seeded.path, live.seeded.key),
          ).resolves.toBeNull();
          await expect(secrets.getDynamicDbCredentials()).resolves.toBeNull();
        });
      });
    }
  });
}
