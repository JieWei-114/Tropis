import { Inject, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, Profile, VerifyCallback } from 'passport-google-oauth20';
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

interface FailingStrategy {
  fail(challenge: { message: string }): void;
}

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  private readonly configured: boolean;

  constructor(config: ConfigService, @Inject(KEYED_HMAC) hmac: KeyedHmacPort) {
    const clientID = config.getOrThrow<string>('GOOGLE_CLIENT_ID');
    const clientSecret = config.getOrThrow<string>('GOOGLE_CLIENT_SECRET');

    // passport-google-oauth20 validates clientID in the constructor — supply a
    // placeholder so the class can be instantiated without credentials.
    // authenticate() is overridden below to fail fast when unconfigured.
    super({
      clientID: clientID || 'unconfigured',
      clientSecret: clientSecret || 'unconfigured',
      callbackURL: config.getOrThrow<string>('GOOGLE_CALLBACK_URL'),
      scope: ['email', 'profile'],
      store: new SignedOAuthStateStore(
        hmac,
        Date.now,
        nativeOAuthRedirectList(config.get<string>('NATIVE_OAUTH_REDIRECTS')),
      ) as unknown as StateStore,
    });

    this.configured = !!(clientID && clientSecret);
  }

  // Override authenticate so unconfigured routes fail with a clear message
  // instead of attempting an OAuth flow with dummy credentials.
  authenticate(req: Request, options?: object) {
    if (!this.configured) {
      (this as unknown as FailingStrategy).fail({
        message: 'Google OAuth is not configured on this server',
      });
      return;
    }
    super.authenticate(req, options);
  }

  validate(
    _accessToken: string,
    _refreshToken: string,
    profile: Profile,
    done: VerifyCallback,
  ): void {
    // Only accept a VERIFIED primary email. passport-google-oauth20 exposes
    // per-email `verified` ('true'/true); an unverified email must not be
    // allowed to link to an existing account (account-takeover vector).
    const primary = profile.emails?.find(
      (e) =>
        (e as { verified?: boolean | string }).verified === true ||
        (e as { verified?: boolean | string }).verified === 'true',
    );
    if (!primary?.value) {
      return done(
        new Error('Google account has no verified email address'),
        undefined,
      );
    }

    const user: OAuthUserProfile = {
      provider: 'google',
      providerId: profile.id,
      email: primary.value,
      name: profile.displayName ?? primary.value.split('@')[0],
      emailVerified: true,
    };

    done(null, user);
  }
}
