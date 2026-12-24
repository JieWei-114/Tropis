import { clientVersionCheck, parseMinimums } from '../client-version';

describe('clientVersionCheck', () => {
  const check = clientVersionCheck('ios@1.10.2, desktop@2.0.0');

  it.each(['ios@1.10.1', 'ios@1.9.9', 'ios@0.99.99', 'desktop@1.99.0-beta.1'])(
    'refuses %s',
    (client) => {
      expect(() => check(client)).toThrow(
        expect.objectContaining({ code: 'CLIENT_TOO_OLD' }),
      );
    },
  );

  it.each([
    'ios@1.10.2',
    'ios@1.11.0',
    'desktop@10.0.0',
    // No minimum, no version, or nothing we know: partners and scripts.
    'web@0.0.1',
    'curl/8.7.1',
    '',
    undefined,
  ])('lets %s through', (client) => {
    expect(() => check(client)).not.toThrow();
  });

  it.each(['ios', 'ios@1.2', 'ios@1.0.0,ios@2.0.0'])(
    'does not start with %s as a minimum',
    (value) => {
      expect(() => parseMinimums(value)).toThrow();
    },
  );
});
