/**
 * Native-shell session plumbing: which shell the console runs in, where the
 * refresh token lives there (iOS Keychain / Android Keystore through the
 * secure storage plugin, the desktop OS keyring through the Tauri shell's
 * commands), how an OAuth sign-in leaves for the system browser and how its
 * custom-scheme callback comes back.
 *
 * A shell counts as native only when the page is served from a shell origin
 * (NATIVE_SESSION_ORIGINS): `pnpm tauri dev` and Capacitor live reload load
 * the Vite dev server, whose origin is a web origin, and keep the cookie flow.
 *
 * The plugins behind it are loaded on first use and only in the shell that has
 * them: a browser, which needs none, does not download them.
 */

import type { SecureTokenStore } from '@tropis/sdk';
import { reportCrash, type CrashReport } from './telemetry';
import {
  DEFAULT_NATIVE_OAUTH_REDIRECT,
  NATIVE_SESSION_ORIGINS,
} from '@tropis/shared';

export type NativeShell = 'capacitor' | 'tauri';

const capacitor = () => import('./native-capacitor');
const tauri = () => import('./native-tauri');

/** One of the desktop shell's commands (apps/desktop/src-tauri/src). */
async function invoke<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const shell = await tauri();
  return args ? shell.invoke<T>(command, args) : shell.invoke<T>(command);
}

const REFRESH_TOKEN_KEY = 'tropis.refresh-token';
const PKCE_VERIFIER_KEY = 'tropis.oauth-pkce';
// The same URL the SDK sends as the sign-in's return address.
const CALLBACK_PREFIX = DEFAULT_NATIVE_OAUTH_REDIRECT;
const TAURI_CALLBACK_EVENT = 'oauth-callback';

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Whether a Capacitor bridge is there: the same check @capacitor/core makes
 * (`getPlatformId`), without loading it.
 */
function isCapacitor(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as Window & {
    androidBridge?: unknown;
    webkit?: { messageHandlers?: { bridge?: unknown } };
  };
  return Boolean(w.androidBridge ?? w.webkit?.messageHandlers?.bridge);
}

/** The native shell the console runs in, or null in a browser. */
export function nativeShell(
  origin: string = globalThis.location?.origin ?? '',
): NativeShell | null {
  if (!(NATIVE_SESSION_ORIGINS as readonly string[]).includes(origin)) {
    return null;
  }
  if (isCapacitor()) return 'capacitor';
  if (isTauri()) return 'tauri';
  return null;
}

export type Platform = 'web' | 'desktop' | 'android' | 'ios';

/** What the console runs as, by the names MIN_CLIENT_VERSIONS uses. */
export function platform(shell: NativeShell | null = nativeShell()): Platform {
  if (shell === 'tauri') return 'desktop';
  if (shell === 'capacitor') {
    return 'androidBridge' in window ? 'android' : 'ios';
  }
  return 'web';
}

/** The newer version the desktop app could install, or null. */
export const checkForUpdate = () => invoke<string | null>('check_update');

/**
 * Installs it and restarts the app, so this only resolves (to false) when
 * there was nothing to install.
 */
export const installUpdate = () => invoke<boolean>('install_update');

/** The OS secure store of a shell, as the SDK's SecureTokenStore. */
export function secureTokenStore(shell: NativeShell): SecureTokenStore {
  if (shell === 'tauri') {
    return {
      get: async () =>
        (await invoke<string | null>('session_token_get')) ?? null,
      set: (token) => invoke('session_token_set', { token }),
      clear: () => invoke('session_token_clear'),
    };
  }
  return keychainEntry(REFRESH_TOKEN_KEY);
}

/** One value in the iOS Keychain / Android Keystore, on this device only. */
function keychainEntry(key: string): SecureTokenStore {
  return {
    async get() {
      const { SecureStorage } = await capacitor();
      const value = await SecureStorage.get(key, false, false);
      return typeof value === 'string' && value ? value : null;
    },
    async set(value) {
      const { SecureStorage, KeychainAccess } = await capacitor();
      await SecureStorage.set(
        key,
        value,
        false,
        false,
        KeychainAccess.afterFirstUnlockThisDeviceOnly,
      );
    },
    async clear() {
      const { SecureStorage } = await capacitor();
      await SecureStorage.remove(key, false);
    },
  };
}

/**
 * Where the mobile shell keeps an OAuth sign-in's PKCE verifier: the OS may
 * kill the app while the user is in the system browser, and sessionStorage
 * dies with it. Desktop processes are not reclaimed that way, so Tauri keeps
 * the SDK's default (sessionStorage) and gets undefined here.
 */
export function pkceStore(shell: NativeShell): SecureTokenStore | undefined {
  if (shell !== 'capacitor') return undefined;
  return keychainEntry(PKCE_VERIFIER_KEY);
}

/**
 * Reports the crash that ended an earlier run of the native shell, if one did:
 * a process that is going down cannot send anything itself, so it is kept on
 * the device until the next start (apps/desktop/src-tauri/src/crash.rs, and
 * CrashReportsPlugin in android/ and ios/).
 */
export async function reportNativeCrash(
  shell: NativeShell | null = nativeShell(),
): Promise<void> {
  if (!shell) return;
  try {
    if (shell === 'capacitor') {
      const { CrashReports } = await capacitor();
      // An event, since iOS may hand it over only after the start.
      await CrashReports.addListener('crash', reportCrash);
      return;
    }
    const crash = await invoke<CrashReport | null>('take_crash_report');
    if (crash) reportCrash(crash);
  } catch {
    // An older shell, which keeps none.
  }
}

/** Opens an OAuth start URL in the system browser. */
export async function openInSystemBrowser(
  shell: NativeShell,
  url: string,
): Promise<void> {
  if (shell === 'tauri') {
    await invoke('open_oauth_url', { url });
    return;
  }
  const { Browser } = await capacitor();
  await Browser.open({ url });
}

/** The one-time code of a `tropis://auth/callback#code=...` URL. */
export function callbackCode(url: string): string | null {
  if (!url.startsWith(CALLBACK_PREFIX)) return null;
  const rest = url.slice(CALLBACK_PREFIX.length);
  if (rest && !rest.startsWith('#') && !rest.startsWith('?')) return null;
  const hash = rest.indexOf('#');
  if (hash < 0) return null;
  return new URLSearchParams(rest.slice(hash + 1)).get('code') || null;
}

/**
 * Calls `onCode` with the code of every OAuth callback deep link, including
 * the one that launched the app. Returns the unsubscribe.
 */
// The launch URL stays the same for the life of the process, so it is
// delivered once per process, not once per subscription.
const deliveredLaunchUrls = new Set<string>();

export function onOAuthCallback(
  shell: NativeShell,
  onCode: (code: string) => void,
): () => void {
  let seen = '';
  let active = true;
  const handle = (url: string | null | undefined) => {
    if (!active || !url || url === seen) return;
    const code = callbackCode(url);
    if (!code) return;
    seen = url;
    onCode(code);
  };

  if (shell === 'tauri') {
    // The shell keeps the last callback until it is taken, so the event is
    // only a nudge: the code is always read with take_oauth_callback, which
    // empties the slot. A code is then handled once, never handed back to a
    // later subscription after it was used.
    const take = () =>
      void invoke<string | null>('take_oauth_callback')
        .then(handle)
        .catch(() => undefined);
    const unlisten = tauri().then(({ listen }) =>
      listen<string>(TAURI_CALLBACK_EVENT, take),
    );
    // A callback that arrived before this listener (the one that launched
    // the app) is waiting in the slot already.
    void unlisten.then(take).catch(() => undefined);
    return () => {
      active = false;
      void unlisten.then((off) => off()).catch(() => undefined);
    };
  }

  const listener = capacitor().then(({ App, Browser }) => {
    void App.getLaunchUrl()
      .then((launch) => {
        const url = launch?.url;
        if (!url || deliveredLaunchUrls.has(url)) return;
        deliveredLaunchUrls.add(url);
        handle(url);
      })
      .catch(() => undefined);
    return App.addListener('appUrlOpen', ({ url }) => {
      if (callbackCode(url)) void Browser.close().catch(() => undefined);
      handle(url);
    });
  });
  return () => {
    active = false;
    void listener.then((l) => l.remove()).catch(() => undefined);
  };
}

/**
 * Android's back gesture: `onBack` hears it, with whether the web view has
 * history to go back to and a way to leave the app. Returns the unsubscribe.
 */
export function onBackButton(
  onBack: (back: { canGoBack: boolean; exitApp: () => void }) => void,
): () => void {
  if (!isCapacitor()) return () => undefined;
  let active = true;
  const listener = capacitor().then(({ App }) =>
    App.addListener('backButton', ({ canGoBack }) => {
      if (active) onBack({ canGoBack, exitApp: () => void App.exitApp() });
    }),
  );
  return () => {
    active = false;
    void listener.then((l) => l.remove()).catch(() => undefined);
  };
}
