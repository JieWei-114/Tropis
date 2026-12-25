import { ConfigService } from '@nestjs/config';
import { GithubStrategy } from '../strategies/github.strategy';
import { testKeyedHmac } from './token-fixtures';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const EMAILS = [{ email: 'ada@example.com', primary: true, verified: true }];

describe('GithubStrategy', () => {
  const strategy = new GithubStrategy(
    new ConfigService({
      GITHUB_CLIENT_ID: 'id',
      GITHUB_CLIENT_SECRET: 'secret',
      GITHUB_CALLBACK_URL: 'http://localhost/cb',
    }),
    testKeyedHmac(),
  );
  const signIn = async (user: Response, emails: Response) => {
    jest
      .spyOn(global, 'fetch')
      .mockImplementation((url) =>
        Promise.resolve((url as string).endsWith('/emails') ? emails : user),
      );
    const done = jest.fn();
    await strategy.validate('token', '', {}, done);
    return done.mock.calls[0] as [Error | null, unknown];
  };

  afterEach(() => jest.restoreAllMocks());

  it('names the account by its GitHub id', async () => {
    const [err, profile] = await signIn(
      json({ id: 7, login: 'ada' }),
      json(EMAILS),
    );
    expect(err).toBeNull();
    expect(profile).toMatchObject({
      providerId: '7',
      email: 'ada@example.com',
    });
  });

  // Reproduces the gap: GitHub's error body has no id, so the account was
  // linked to "undefined", and the next such person signed in to it.
  it.each([
    ['an error', json({ message: 'rate limited' }, 403), json(EMAILS)],
    ['no id', json({ login: 'ada' }), json(EMAILS)],
    ['an error for the emails', json({ id: 7 }), json({ message: 'no' }, 500)],
  ])('signs nobody in when GitHub answers %s', async (_case, user, emails) => {
    const [err, profile] = await signIn(user, emails);
    expect(err).toBeInstanceOf(Error);
    expect(profile).toBeUndefined();
  });
});
