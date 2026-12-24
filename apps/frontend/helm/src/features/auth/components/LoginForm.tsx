import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { z } from 'zod';
import {
  login,
  signUp,
  getToken,
  openOAuthStart,
  startOAuthSignIn,
  type OAuthProvider,
} from '../../../lib/api';
import { env } from '../../../lib/env';
import { errorMessage } from '../../../lib/error';
import { rememberPage } from '../../../lib/returnTo';
import { tracker } from '../../../lib/tracking';
import { useZodForm, optionalAgeString } from '../../../lib/forms';
import { TRACKING_EVENTS } from '@tropis/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { HumanCheck } from './HumanCheck';

interface Props {
  onLogin: (token: string) => void;
}

type Mode = 'login' | 'register';

/**
 * One schema shape for both modes — name is only required in register mode,
 * so the form's value type stays stable when the user switches tabs.
 */
function makeSchema(mode: Mode, t: TFunction) {
  return z.object({
    name:
      mode === 'register'
        ? z.string().min(1, t('auth.validation.nameRequired'))
        : z.string(),
    age: optionalAgeString(t('auth.validation.ageRange')),
    email: z.string().email(t('auth.validation.emailInvalid')),
    password: z.string().min(8, t('auth.validation.passwordMin8')),
  });
}

type FormValues = z.infer<ReturnType<typeof makeSchema>>;

const EMPTY: FormValues = { name: '', age: '', email: '', password: '' };

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs text-danger">
      {message}
    </p>
  );
}

const OAUTH_PROVIDERS: Array<{ id: OAuthProvider; label: string }> = [
  { id: 'google', label: 'Google' },
  { id: 'github', label: 'GitHub' },
];

export function LoginForm({ onLogin }: Props) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('login');
  const [error, setError] = useState('');
  const [redirecting, setRedirecting] = useState<OAuthProvider | null>(null);
  const [humanToken, setHumanToken] = useState<string | null>(null);
  const [challenge, setChallenge] = useState(0);
  const siteKey = mode === 'register' ? env.VITE_TURNSTILE_SITE_KEY : '';

  // The SDK keeps a PKCE verifier for this tab and returns the provider
  // URL carrying its challenge; the callback trades the code with it. A
  // native shell opens it in the system browser and stays on this screen.
  const signInWith = async (provider: OAuthProvider) => {
    setError('');
    setRedirecting(provider);
    try {
      rememberPage();
      const leaving = await openOAuthStart(await startOAuthSignIn(provider));
      if (!leaving) setRedirecting(null);
    } catch (err) {
      setRedirecting(null);
      setError(errorMessage(err));
    }
  };

  const schema = useMemo(() => makeSchema(mode, t), [mode, t]);
  const {
    register,
    handleSubmit,
    reset: resetForm,
    getValues,
    formState: { errors, isSubmitting },
  } = useZodForm(schema, { defaultValues: EMPTY });

  const show = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setError('');
    resetForm({ ...EMPTY, email: getValues('email') });
  };
  const providers = OAUTH_PROVIDERS.filter((p) =>
    env.VITE_OAUTH_PROVIDERS.includes(p.id),
  );

  const onSubmit = async ({ name, age, email, password }: FormValues) => {
    setError('');
    try {
      if (mode === 'register') {
        try {
          await signUp(
            {
              name,
              email,
              password,
              age: age ? parseInt(age, 10) : undefined,
            },
            ...(humanToken ? [{ humanCheckToken: humanToken }] : []),
          );
        } finally {
          // Good for one call, whatever its answer.
          setHumanToken(null);
          setChallenge((n) => n + 1);
        }
        tracker.track(TRACKING_EVENTS.USER_REGISTER.name);
        // Auto-login after successful registration. The account exists now,
        // so a failed login must not leave the register form up: submitting
        // it again only answers "email already exists". Move to sign-in with
        // the email filled in instead.
        try {
          await login(email, password);
        } catch (err) {
          setMode('login');
          resetForm({ ...EMPTY, email });
          setError(
            t('auth.registeredSignInFailed', { reason: errorMessage(err) }),
          );
          return;
        }
      } else {
        await login(email, password);
      }
      tracker.track(TRACKING_EVENTS.USER_LOGIN.name, { mode });
      onLogin(getToken()!);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const tabClass = (active: boolean) =>
    `flex-1 cursor-pointer rounded-md border-none py-1.75 text-ui font-medium transition-colors ${
      active
        ? 'bg-raised text-heading'
        : 'bg-transparent text-muted hover:text-body'
    }`;

  return (
    <div className="flex min-h-[calc(100dvh-58px)] flex-col items-center justify-center gap-7 px-4 py-10">
      <div className="flex max-w-90 flex-col items-center gap-3 text-center">
        <span className="size-9 rounded-lg bg-primary" aria-hidden="true" />
        <h1 className="text-2xl font-bold tracking-title text-heading">
          {mode === 'login' ? t('auth.welcome') : t('auth.welcomeNew')}
        </h1>
        <p className="text-sm text-pretty text-muted">{t('auth.intro')}</p>
      </div>
      <Card className="w-full max-w-100">
        <form
          className="flex flex-col gap-4.5 p-7 max-md:p-5"
          noValidate
          onSubmit={(e) => {
            void handleSubmit(onSubmit)(e);
          }}
        >
          {/* Mode toggle */}
          <div className="flex rounded-lg border border-border bg-input p-0.75">
            <Button
              type="button"
              aria-pressed={mode === 'login'}
              variant="plain"
              size="none"
              className={tabClass(mode === 'login')}
              onClick={() => show('login')}
            >
              {t('auth.signIn')}
            </Button>
            <Button
              type="button"
              aria-pressed={mode === 'register'}
              variant="plain"
              size="none"
              className={tabClass(mode === 'register')}
              onClick={() => show('register')}
            >
              {t('auth.register')}
            </Button>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
              data-testid="login-error"
            >
              {error}
            </p>
          )}

          {mode === 'register' && (
            <div className="flex gap-3.5">
              <div className="flex flex-1 flex-col gap-1.25">
                <Label htmlFor="login-name">{t('auth.name')}</Label>
                <Input
                  id="login-name"
                  data-testid="login-name"
                  type="text"
                  autoComplete="name"
                  aria-invalid={errors.name ? true : undefined}
                  aria-describedby={
                    errors.name ? 'login-name-error' : undefined
                  }
                  {...register('name')}
                />
                <FieldError
                  id="login-name-error"
                  message={errors.name?.message}
                />
              </div>
              <div className="flex max-w-20 flex-1 flex-col gap-1.25">
                <Label htmlFor="login-age">{t('auth.age')}</Label>
                <Input
                  id="login-age"
                  data-testid="login-age"
                  type="number"
                  min={1}
                  max={120}
                  aria-invalid={errors.age ? true : undefined}
                  aria-describedby={errors.age ? 'login-age-error' : undefined}
                  {...register('age')}
                />
                <FieldError
                  id="login-age-error"
                  message={errors.age?.message}
                />
              </div>
            </div>
          )}

          <div className="flex flex-1 flex-col gap-1.25">
            <Label htmlFor="login-email">{t('auth.email')}</Label>
            <Input
              id="login-email"
              data-testid="login-email"
              type="email"
              autoComplete="email"
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={errors.email ? 'login-email-error' : undefined}
              {...register('email')}
            />
            <FieldError
              id="login-email-error"
              message={errors.email?.message}
            />
          </div>

          <div className="flex flex-1 flex-col gap-1.25">
            <Label htmlFor="login-password">{t('auth.password')}</Label>
            <Input
              id="login-password"
              data-testid="login-password"
              type="password"
              autoComplete={
                mode === 'login' ? 'current-password' : 'new-password'
              }
              aria-invalid={errors.password ? true : undefined}
              aria-describedby={
                errors.password ? 'login-password-error' : undefined
              }
              {...register('password')}
            />
            <FieldError
              id="login-password-error"
              message={errors.password?.message}
            />
          </div>

          {siteKey && (
            <HumanCheck
              key={challenge}
              siteKey={siteKey}
              action="sign_up"
              onToken={setHumanToken}
            />
          )}

          <Button
            type="submit"
            className="w-full"
            busy={isSubmitting}
            disabled={siteKey !== '' && !humanToken}
          >
            {isSubmitting
              ? mode === 'register'
                ? t('auth.creatingAccount')
                : t('auth.signingIn')
              : mode === 'register'
                ? t('auth.createAccountAndSignIn')
                : t('auth.signIn')}
          </Button>

          {mode === 'login' && providers.length > 0 && (
            <>
              <p className="text-center text-xs text-muted">
                {t('auth.oauth.or')}
              </p>
              {providers.map((p) => (
                <Button
                  key={p.id}
                  type="button"
                  variant="outline"
                  className="w-full"
                  data-testid={`oauth-${p.id}`}
                  disabled={redirecting !== null}
                  onClick={() => void signInWith(p.id)}
                >
                  {redirecting === p.id
                    ? t('auth.oauth.starting')
                    : t('auth.oauth.continueWith', { provider: p.label })}
                </Button>
              ))}
            </>
          )}
        </form>
      </Card>
    </div>
  );
}
