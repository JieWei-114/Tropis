import { Suspense, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { TRACKING_EVENTS } from '@tropis/shared';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Toasts } from '../components/Toasts';
import { ErrorBoundary } from '../features/errors';
import { PrivacyChoices } from '../features/privacy';
import type { RealtimeEvent } from '../lib/realtime';
import { tracker } from '../lib/tracking';
import { useAuthStore } from '../state/zustand/authStore';
import { useToastStore } from '../state/zustand/toastStore';
import { PageFallback } from './PageFallback';
import { preload } from './preload';
import { RouteErrorBoundary } from './RouteErrorBoundary';
import { useTheme, type Theme } from './ThemeProvider';
import { useRealtimeSync } from './useRealtimeSync';

const NAV_LINKS: { to: string; labelKey: string }[] = [
  { to: '/analytics', labelKey: 'nav.analytics' },
  { to: '/users', labelKey: 'nav.users' },
  { to: '/stack', labelKey: 'nav.stack' },
];

const THEME_OPTIONS: Theme[] = ['light', 'dark', 'system'];

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const { t } = useTranslation();
  const label = `${t(`theme.${theme}`)} — ${t('theme.choose')}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="cursor-pointer rounded-md border border-border bg-transparent px-2 py-1 text-[13px] leading-none transition-colors hover:bg-raised"
          title={label}
          aria-label={label}
        >
          {t(`theme.${theme}`)}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(v) => setTheme(v as Theme)}
        >
          {THEME_OPTIONS.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {t(`theme.${option}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'EN' },
  { code: 'zh', label: '中文' },
];

function LanguageSwitcher() {
  const { t, i18n } = useTranslation();
  const current =
    LANGUAGES.find((l) => i18n.resolvedLanguage?.startsWith(l.code)) ??
    LANGUAGES[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="cursor-pointer rounded-md border border-border bg-transparent px-2 py-1 text-[13px] leading-none transition-colors hover:bg-raised"
          title={t('nav.language')}
          // The visible text comes first, so "click EN" works by voice.
          aria-label={`${current.label} — ${t('nav.language')}`}
        >
          {current.label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={current.code}
          onValueChange={(code) => {
            void i18n.changeLanguage(code); // persisted to localStorage by the detector
          }}
        >
          {LANGUAGES.map((l) => (
            <DropdownMenuRadioItem key={l.code} value={l.code}>
              {l.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What a signed-in user sees around every page: navigation, menus, toasts. */
export function Shell() {
  const { t } = useTranslation();
  const logout = useAuthStore((s) => s.logout);
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  const push = useToastStore((s) => s.push);

  const announce = useCallback(
    ({ payload }: RealtimeEvent) => {
      if (payload.case === 'userCreated') {
        const name = payload.value.name || t('toasts.someone');
        push({
          type: 'success',
          title: t('toasts.newUserTitle'),
          message: t('toasts.newUserJoined', { name }),
        });
      } else if (payload.case === 'userUpdated') {
        // Sent only to the user whose account it is.
        push({
          type: 'info',
          title: t('toasts.userUpdatedTitle'),
          message: t('toasts.userUpdatedBody'),
        });
      } else if (payload.case === 'notification') {
        push({
          type: 'info',
          title: t('toasts.notification'),
          message: payload.value.message,
        });
      }
    },
    [push, t],
  );

  const live = useRealtimeSync(announce);

  const navItem = ({ isActive }: { isActive: boolean }) =>
    `relative flex items-center rounded-lg px-3 py-2 text-[13.5px] transition-colors ${
      isActive
        ? 'bg-primary/12 font-semibold text-primary-soft'
        : 'font-medium text-muted hover:bg-surface hover:text-body'
    }`;

  const navList = (onNavigate?: () => void) =>
    NAV_LINKS.map(({ to, labelKey }) => (
      <NavLink
        key={to}
        to={to}
        onPointerEnter={() => preload(to)}
        onFocus={() => preload(to)}
        onClick={() => {
          tracker.track(TRACKING_EVENTS.NAV_CLICK.name, {
            to,
            label: t(labelKey),
          });
          onNavigate?.();
        }}
        className={navItem}
      >
        {({ isActive }: { isActive: boolean }) => (
          <>
            {isActive && (
              <span className="absolute top-1/2 left-0 h-4 w-[3px] -translate-y-1/2 rounded-full bg-primary" />
            )}
            {t(labelKey)}
          </>
        )}
      </NavLink>
    ));

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[200] focus:rounded-md focus:bg-primary-soft focus:px-3 focus:py-1.5 focus:text-[13px] focus:text-primary-foreground"
      >
        {t('nav.skipToContent')}
      </a>

      {/*
        Column on mobile, row from md up. The sidebar (md+), the mobile top bar
        and <main> are siblings in this container, so a row layout gives the
        full-width mobile header the whole line and leaves <main> with no width.
      */}
      <div className="flex min-h-dvh flex-col md:flex-row">
        {/* ── Sidebar (desktop) ── */}
        <aside className="sticky top-0 hidden h-dvh w-[232px] shrink-0 flex-col gap-1 border-r border-border bg-card px-3 py-5 md:flex">
          <div className="flex items-center gap-2 px-2 pb-5 text-[16px] font-bold tracking-[-0.3px] text-heading">
            <span className="h-5 w-5 rounded-[6px] bg-primary" />
            Tropis
          </div>
          <nav className="flex flex-col gap-1">{navList()}</nav>

          <div className="mt-auto flex flex-col gap-3 border-t border-border-soft pt-4">
            <span
              className={`inline-flex items-center gap-[6px] self-start rounded-full border px-2.5 py-[3px] text-[11px] font-semibold ${
                live
                  ? 'border-success/25 bg-success/10 text-success'
                  : 'border-border bg-surface text-muted'
              }`}
            >
              <span className="h-1.5 w-1.5 animate-blink rounded-full bg-current" />
              {live ? t('nav.live') : t('nav.connecting')}
            </span>
            <div className="flex items-center gap-2 px-0.5">
              <LanguageSwitcher />
              <ThemeToggle />
            </div>
            <button
              onClick={() => void logout()}
              className="rounded-lg border border-border px-3 py-1.5 text-left text-[13px] text-muted transition-colors hover:bg-surface hover:text-body"
            >
              {t('users.logout')}
            </button>
          </div>
        </aside>

        {/* ── Mobile top bar ── */}
        {/*
          Two rows on purpose. The nav needs its own row because sharing one
          with the brand and the controls leaves the scroller about a tab wide,
          hiding every destination but the first behind a horizontal swipe.
        */}
        <header className="sticky top-0 z-[100] flex w-full flex-col gap-1.5 border-b border-border bg-background/85 px-3 py-2.5 backdrop-blur-md md:hidden">
          <div className="flex items-center gap-2">
            <span className="flex shrink-0 items-center gap-2 text-[15px] font-bold text-heading">
              <span className="h-4 w-4 rounded-[5px] bg-primary" />
              Tropis
            </span>
            <span
              className={`ml-auto inline-flex shrink-0 items-center gap-[5px] rounded-full border px-2 py-[2px] text-[10px] font-semibold ${
                live
                  ? 'border-success/25 bg-success/10 text-success'
                  : 'border-border bg-surface text-muted'
              }`}
            >
              <span className="h-1.5 w-1.5 animate-blink rounded-full bg-current" />
              {live ? t('nav.live') : t('nav.connecting')}
            </span>
            <LanguageSwitcher />
            <ThemeToggle />
            <button
              onClick={() => void logout()}
              className="cursor-pointer rounded-md border border-border bg-transparent px-2 py-1 text-[12px] text-muted transition-colors hover:bg-surface hover:text-body"
            >
              {t('users.logout')}
            </button>
          </div>
          <nav className="scrollbar-none flex min-w-0 gap-1 overflow-x-auto">
            {navList()}
          </nav>
        </header>

        <main id="main-content" className="min-w-0 flex-1">
          <RouteErrorBoundary>
            <Suspense fallback={<PageFallback />}>
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
          <PrivacyChoices />
        </main>
      </div>

      <ErrorBoundary name="toasts" variant="panel">
        <Toasts toasts={toasts} onDismiss={dismiss} />
      </ErrorBoundary>
    </>
  );
}
