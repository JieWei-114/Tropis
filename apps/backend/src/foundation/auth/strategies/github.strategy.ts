import { Inject, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, VerifyCallback } from 'passport-oauth2';
import {
  KEYED_HMAC,
  type KeyedHmacPort,
} from '../../../infrastructure/crypto/keyed-hmac.port';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { OAuthUserProfile } from '../interfaces/oauth-profile.interface';
import type { StateStore } from 'passport-oauth2';
import { SignedOAuthStateStore } from './oauth-state.store';
import { nativeOAuthRedirectList } from '../../../config/cors.constants';

/** Someone waits in front of a blank page meanwhile. */
const GITHUB_TIMEOUT_MS = 10_000;

interface FailingStrategy {
  fail(challenge: { message: string }): void;
}

// Uses passport-oauth2 (maintained) instead of the abandoned passport-github2 /
// unmaintained passport-github. GitHub's OAuth2 endpoints are standard; no
// GitHub-specific Passport package is needed.
@Injectable()
export class GithubStrategy extends PassportStrategy(Strategy, 'github') {
  private readonly configured: boolean;

  constructor(config: ConfigService, @Inject(KEYED_HMAC) hmac: KeyedHmacPort) {
    const clientID = config.getOrThrow<string>('GITHUB_CLIENT_ID');
    const clientSecret = config.getOrThrow<string>('GITHUB_CLIENT_SECRET');

    super({
      authorizationURL: 'https://github.com/login/oauth/authorize',
      tokenURL: 'https://github.com/login/oauth/access_token',
      clientID: clientID || 'unconfigured',
      clientSecret: clientSecret || 'unconfigured',
      callbackURL: config.getOrThrow<string>('GITHUB_CALLBACK_URL'),
      scope: ['user:email'],
      store: new SignedOAuthStateStore(
        hmac,
        Date.now,
        nativeOAuthRedirectList(config.get<string>('NATIVE_OAUTH_REDIRECTS')),
      ) as unknown as StateStore,
    });

    this.configured = !!(clientID && clientSecret);
  }

  authenticate(req: Request, options?: object) {
    if (!this.configured) {
      (this as unknown as FailingStrategy).fail({
        message: 'GitHub OAuth is not configured on this server',
      });
      return;
    }
    super.authenticate(req, options);
  }

  async validate(
    accessToken: string,
    _refreshToken: string,
    _profile: unknown,
    done: VerifyCallback,
  ): Promise<void> {
    try {
      const [githubUser, emails] = await Promise.all([
        githubApi<{ id: number; login: string; name?: string }>(
          '/user',
          accessToken,
        ),
        githubApi<
          Array<{ email: string; primary: boolean; verified: boolean }>
        >('/user/emails', accessToken),
      ]);
      // The id is what the account is linked by: one that is missing would
      // sign everyone without an id in to the same account.
      if (!Number.isSafeInteger(githubUser.id)) {
        throw new Error('GitHub answered without a user id');
      }

      const primary = emails.find((e) => e.primary && e.verified);
      if (!primary) {
        done(new Error('GitHub account has no verified primary email address'));
        return;
      }

      const profile: OAuthUserProfile = {
        provider: 'github',
        providerId: String(githubUser.id),
        email: primary.email,
        name:
          githubUser.name ?? githubUser.login ?? primary.email.split('@')[0],
        emailVerified: true, // guaranteed by the `primary && verified` filter above
      };

      done(null, profile);
    } catch (err) {
      done(err as Error);
    }
  }
}

/** One read of GitHub's API; anything but a success rejects. */
async function githubApi<T>(path: string, accessToken: string): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'tropis' },
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
  return (await res.json()) as T;
}
