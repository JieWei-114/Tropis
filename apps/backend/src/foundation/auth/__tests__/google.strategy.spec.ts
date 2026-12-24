import { ConfigService } from '@nestjs/config';
import type { Profile } from 'passport-google-oauth20';
import { GoogleStrategy } from '../strategies/google.strategy';
import { testKeyedHmac } from './token-fixtures';

const strategyWith = (secret: string) =>
  new GoogleStrategy(
    new ConfigService({
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: secret,
      GOOGLE_CALLBACK_URL: 'http://localhost/cb',
    }),
    testKeyedHmac(),
  );

describe('GoogleStrategy', () => {
  const signIn = (emails: object[]) => {
    const done = jest.fn();
    const profile = { id: '7', displayName: 'Ada', emails };
    strategyWith('secret').validate('', '', profile as Profile, done);
    return done.mock.calls[0] as [Error | null, unknown];
  };

  // Whoever types another person's address must not get their account.
  it('takes the first address Google has verified, never another', () => {
    const [err, profile] = signIn([
      { value: 'victim@example.com', verified: false },
      { value: 'ada@example.com', verified: 'true' },
    ]);
    expect(err).toBeNull();
    expect(profile).toMatchObject({
      provider: 'google',
      providerId: '7',
      email: 'ada@example.com',
    });
  });

  it('signs nobody in without a verified address', () => {
    const [err, profile] = signIn([{ value: 'victim@example.com' }]);
    expect(err).toBeInstanceOf(Error);
    expect(profile).toBeUndefined();
  });

  it('says so when the server has no Google credentials', () => {
    const strategy = strategyWith('');
    const fail = jest.fn();
    strategy.authenticate.call(Object.assign(strategy, { fail }), {} as never);
    expect(fail).toHaveBeenCalledWith({
      message: 'Google OAuth is not configured on this server',
    });
  });
});
