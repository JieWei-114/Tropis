import { Button } from '@/components/ui/button';
import { Suspense, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import {
  ChartColumn,
  Coins,
  ListTree,
  LogOut,
  Monitor,
  Moon,
  ServerCog,
  Sun,
  UsersRound,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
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
import { UpdateNotice } from '../features/updates';
import type { RealtimeEvent } from '../lib/realtime';
import { tracker } from '../lib/tracking';
import { usePermissions } from '../state/tanstack/usePermissions';
import { useAuthStore } from '../state/zustand/authStore';
import {
  createdKey,
  savedKey,
  useToastStore,
} from '../state/zustand/toastStore';
import { PageFallback } from './PageFallback';
import { mayOpen, preload, type PagePath } from './preload';
import { RouteErrorBoundary } from './RouteErrorBoundary';
import { useTheme, type Theme } from './ThemeProvider';
import { useRealtimeSync } from './useRealtimeSync';

const NAV_LINKS: { to: PagePath; labelKey: string; icon: LucideIcon }[] = [
  { to: '/analytics', labelKey: 'nav.analytics', icon: ChartColumn },
  { to: '/events', labelKey: 'nav.events', icon: ListTree },
  { to: '/users', labelKey: 'nav.users', icon: UsersRound },
  { to: '/points', labelKey: 'nav.points', icon: Coins },
  { to: '/operations', labelKey: 'nav.operations', icon: Wrench },
  { to: '/stack', labelKey: 'nav.stack', icon: ServerCog },
];

const THEME_OPTIONS: Theme[] = ['light', 'dark', 'system'];
const THEME_ICONS: Record<Theme, LucideIcon> = {
  light: Sun,
  dark: Moon,
  system: Monitor,
};

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const { t } = useTranslation();
  const Icon = THEME_ICONS[theme];
  const label = `${t(`theme.${theme}`)} — ${t('theme.choose')}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="bar"
          size="bar"
          title={label}
          aria-label={label}
        >
          <Icon size={15} aria-hidden="true" />
          {/* A phone's top bar has room for the icon only. */}
          <span className="max-md:hidden">{t(`theme.${theme}`)}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={12}>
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
        <Button
          type="button"
          variant="bar"
          size="bar"
          title={t('nav.language')}
          // The visible text comes first, so "click EN" works by voice.
          aria-label={`${current.label} — ${t('nav.language')}`}
        >
          {current.label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={12}>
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
  const tell = useToastStore((s) => s.announce);

  const announce = useCallback(
    ({ payload }: RealtimeEvent) => {
      if (payload.case === 'userCreated') {
        const name = payload.value.name || t('toasts.someone');
        tell({
          key: createdKey(payload.value.userId),
          type: 'success',
          title: t('toasts.newUserTitle'),
          message: t('toasts.newUserJoined', { name }),
        });
      } else if (payload.case === 'userUpdated') {
        // Sent only to the user whose account it is.
        tell({
          key: savedKey(payload.value.userId),
          type: 'info',
          title: t('toasts.userUpdatedTitle'),
          message: t('toasts.userUpdatedBody'),
        });
      } else if (payload.case === 'notification') {
        tell({
          type: 'info',
          title: t('toasts.notification'),
          message: payload.value.message,
        });
      }
    },
    [tell, t],
  );

  const live = useRealtimeSync(announce);
  const permissions = usePermissions();

  // On a phone the links share one row, each with its name in small type under
  // its icon: all of them must fit without a swipe, also in the wider system
  // fonts of Android and Linux.
  const navItem = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-2.5 rounded-lg px-3 py-2 text-ui transition-colors max-md:grow max-md:flex-col max-md:gap-1 max-md:px-0.5 max-md:py-1.5 max-md:text-tiny ${
      isActive
        ? 'bg-primary/12 font-semibold text-primary-soft'
        : 'font-medium text-muted hover:bg-surface hover:text-body'
    }`;

  const navList = (onNavigate?: () => void) =>
    NAV_LINKS.filter(({ to }) => mayOpen(to, permissions)).map(
      ({ to, labelKey, icon: Icon }) => (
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
          {
            <>
              <Icon size={16} aria-hidden="true" />
              {t(labelKey)}
            </>
          }
        </NavLink>
      ),
    );

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-dialog focus:rounded-md focus:bg-primary-soft focus:px-3 focus:py-1.5 focus:text-ui focus:text-primary-foreground"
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
        <aside className="sticky top-0 hidden h-dvh w-58 shrink-0 flex-col gap-1 border-r border-border bg-card px-3 py-5 md:flex">
          <div className="flex items-center gap-2 px-2 pb-5 text-base font-bold tracking-title text-heading">
            <span className="h-5 w-5 rounded-md bg-primary" />
            Tropis
          </div>
          <nav className="flex flex-col gap-1">{navList()}</nav>

          <div className="mt-auto flex flex-col gap-3 border-t border-border-soft pt-4">
            <span
              className={`inline-flex items-center gap-1.5 self-start rounded-full border px-2.5 py-0.75 text-micro font-semibold ${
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
            <Button
              onClick={() => void logout()}
              variant="bar"
              size="bar"
              className="text-muted hover:text-body"
            >
              <LogOut size={15} aria-hidden="true" />
              {t('users.logout')}
            </Button>
          </div>
        </aside>

        {/* ── Mobile top bar ── */}
        {/*
          Two rows on purpose. The nav needs its own row because sharing one
          with the brand and the controls leaves the scroller about a tab wide,
          hiding every destination but the first behind a horizontal swipe.
        */}
        <header className="sticky top-0 z-sticky flex w-full flex-col gap-1.5 border-b border-border bg-background/85 px-3 py-2.5 backdrop-blur-md md:hidden">
          <div className="flex items-center gap-2">
            <span className="flex shrink-0 items-center gap-2 text-base font-bold text-heading">
              <span className="h-4 w-4 rounded-chip bg-primary" />
              Tropis
            </span>
            <span
              className={`relative ml-auto inline-flex min-h-5 shrink-0 items-center gap-1.25 rounded-full border px-2 text-tiny font-semibold ${
                live
                  ? 'border-success/25 bg-success/10 text-success'
                  : 'border-border bg-surface text-muted'
              }`}
            >
              <span className="h-1.5 w-1.5 animate-blink rounded-full bg-current" />
              {/* The narrowest phones keep the dot: its colour and this text. */}
              <span className="max-slim:sr-only">
                {live ? t('nav.live') : t('nav.connecting')}
              </span>
            </span>
            <LanguageSwitcher />
            <ThemeToggle />
            <Button
              onClick={() => void logout()}
              variant="bar"
              size="bar"
              className="text-muted hover:text-body"
            >
              {t('users.logout')}
            </Button>
          </div>
          <nav className="scrollbar-none flex min-w-0 gap-1 overflow-x-auto">
            {navList()}
          </nav>
        </header>

        <main id="main-content" className="min-w-0 flex-1">
          <UpdateNotice />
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
