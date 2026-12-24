import { pbkdf2 } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { toTenantId } from '../../../kernel/keyspace';
import { FlagdFlagsAdapter } from '../adapters/flagd/flagd-flags.adapter';
import { FLAG_CATALOG, type FlagDefinition } from '../flags.catalog';
import { assertFeatureOn } from '../flags.port';

/** What the clusters run with (infra/k8s). */
const DEPLOYED = join(
  __dirname,
  '../../../../../../infra/k8s/base/backend/flags.json',
);
const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');

type Flags = Record<string, { defaultVariant: string; targeting?: object }>;
const deployed = () =>
  JSON.parse(readFileSync(DEPLOYED, 'utf8')) as { flags: Flags };

describe('feature flags', () => {
  it('names the same flags in the catalog and the cluster, all as they are by default', () => {
    const { flags } = deployed();
    expect(
      Object.fromEntries(
        Object.entries(flags).map(([k, f]) => [k, f.defaultVariant === 'on']),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(FLAG_CATALOG).map(([k, f]) => [k, f.fallback]),
      ),
    );
  });

  it('has no flag that outlived its date', () => {
    const today = new Date().toISOString().slice(0, 10);
    const all: [string, FlagDefinition][] = Object.entries(FLAG_CATALOG);
    expect(
      all.filter(([, f]) => f.expires && f.expires < today).map(([k]) => k),
    ).toEqual([]);
  });

  describe('from a file', () => {
    let dir: string;
    let flags: FlagdFlagsAdapter;
    let version = 0;

    /** As the kubelet does it: new directory, then the link moves to it. */
    const mount = (content: string) => {
      const data = join(dir, `v${++version}`);
      writeFileSync(data, content);
      symlinkSync(data, join(dir, 'next'));
      renameSync(join(dir, 'next'), join(dir, 'flags.json'));
    };
    const withFlag = (change: object) => {
      const all = deployed();
      Object.assign(all.flags['sign-up'], change);
      return JSON.stringify(all);
    };

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'flags-'));
      flags = new FlagdFlagsAdapter(join(dir, 'flags.json'));
    });
    afterEach(() => flags.onApplicationShutdown());

    it('is switched for one tenant alone', async () => {
      mount(
        withFlag({
          targeting: { if: [{ in: [{ var: 'tenantId' }, ['acme']] }, 'off'] },
        }),
      );
      await flags.onModuleInit();

      await expect(assertFeatureOn(flags, 'sign-up', ACME)).rejects.toThrow(
        expect.objectContaining({ code: 'FEATURE_OFF' }) as Error,
      );
      await expect(
        assertFeatureOn(flags, 'sign-up', GLOBEX),
      ).resolves.toBeUndefined();
    });

    it('follows the mounted file without a restart, and keeps the last good one', async () => {
      mount(withFlag({}));
      await flags.onModuleInit();
      const isOn = () => flags.isOn('sign-up', { tenantId: ACME });
      await expect(isOn()).resolves.toBe(true);

      mount(withFlag({ defaultVariant: 'off' }));
      const until = Date.now() + 15_000;
      while ((await isOn()) && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 200));
      }
      await expect(isOn()).resolves.toBe(false);

      mount('{ not json');
      await new Promise((r) => setTimeout(r, 6_000));
      await expect(isOn()).resolves.toBe(false);
    }, 30_000);

    // The provider reads the file and only then starts to watch it. A switch
    // made between the two was taken for the content it had read, so it did
    // nothing until the next one. Busy threads keep the two apart here.
    it('sees a switch made while it starts', async () => {
      mount(withFlag({}));
      let starting = true;
      const busy = Array.from({ length: 12 }, async () => {
        while (starting) await promisify(pbkdf2)('x', 'y', 50_000, 32, 'sha1');
      });
      await flags.onModuleInit();
      mount(withFlag({ defaultVariant: 'off' }));
      starting = false;
      await Promise.all(busy);

      const until = Date.now() + 12_000;
      const isOn = () => flags.isOn('sign-up', { tenantId: ACME });
      while ((await isOn()) && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 200));
      }
      await expect(isOn()).resolves.toBe(false);
    }, 30_000);

    it('uses the defaults when there is no file', async () => {
      await flags.onModuleInit();
      await expect(flags.isOn('sign-up', { tenantId: ACME })).resolves.toBe(
        true,
      );
    });
  });
});
