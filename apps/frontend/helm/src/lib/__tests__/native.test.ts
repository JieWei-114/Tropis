import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  secure: {
    get: vi.fn(),
    set: vi.fn(),
    remove: vi.fn(),
  },
  invoke: vi.fn(),
  listen: vi.fn(),
  appListeners: [] as Array<(e: { url: string }) => void>,
  onBack: null as ((e: { canGoBack: boolean }) => void) | null,
  exitApp: vi.fn(),
  getLaunchUrl: vi.fn(),
  browserOpen: vi.fn(),
  browserClose: vi.fn(),
  pluginListeners: new Map<string, (e: unknown) => void>(),
  reportCrash: vi.fn(),
}));

vi.mock('@capacitor/app', () => ({
  App: {
    exitApp: m.exitApp,
    addListener: vi.fn((name: string, fn: (e: unknown) => void) => {
      if (name === 'backButton') m.onBack = fn;
      else m.appListeners.push(fn);
      return Promise.resolve({ remove: vi.fn() });
    }),
    getLaunchUrl: m.getLaunchUrl,
  },
}));
vi.mock('@capacitor/browser', () => ({
  Browser: { open: m.browserOpen, close: m.browserClose },
}));
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  KeychainAccess: { afterFirstUnlockThisDeviceOnly: 3 },
  SecureStorage: m.secure,
}));
vi.mock('@capacitor/core', () => ({
  registerPlugin: (name: string) => ({
    addListener: (event: string, onEvent: (e: unknown) => void) => {
      m.pluginListeners.set(`${name} ${event}`, onEvent);
      return Promise.resolve({ remove: vi.fn() });
    },
  }),
}));
vi.mock('../telemetry', () => ({ reportCrash: m.reportCrash }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: m.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: m.listen }));

import {
  callbackCode,
  nativeShell,
  onBackButton,
  onOAuthCallback,
  openInSystemBrowser,
  pkceStore,
  reportNativeCrash,
  secureTokenStore,
} from '../native';

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  m.appListeners.length = 0;
  m.browserClose.mockResolvedValue(undefined);
});

const shellGlobals = window as unknown as Record<string, unknown>;
afterEach(() => {
  delete shellGlobals.__TAURI_INTERNALS__;
  delete shellGlobals.androidBridge;
  delete shellGlobals.webkit;
});

describe('nativeShell', () => {
  it('is null in a browser', () => {
    expect(nativeShell('http://localhost:5173')).toBeNull();
    expect(nativeShell('https://localhost')).toBeNull();
  });

  it('detects Capacitor and Tauri from a shell origin only', () => {
    shellGlobals.webkit = { messageHandlers: { bridge: {} } };
    expect(nativeShell('capacitor://localhost')).toBe('capacitor');
    delete shellGlobals.webkit;
    shellGlobals.androidBridge = {};
    expect(nativeShell('https://localhost')).toBe('capacitor');
    expect(nativeShell('http://localhost:5173')).toBeNull();

    delete shellGlobals.androidBridge;
    shellGlobals.__TAURI_INTERNALS__ = {};
    expect(nativeShell('tauri://localhost')).toBe('tauri');
    expect(nativeShell('http://tauri.localhost')).toBe('tauri');
    expect(nativeShell('http://localhost:5173')).toBeNull();
  });
});

describe('pkceStore', () => {
  it('keeps the mobile verifier under its own key, apart from the refresh token', async () => {
    const store = pkceStore('capacitor')!;
    await store.set('{"verifier":"v"}');
    expect(m.secure.set).toHaveBeenCalledWith(
      'tropis.oauth-pkce',
      '{"verifier":"v"}',
      false,
      false,
      3,
    );
  });

  it('leaves the desktop shell on sessionStorage', () => {
    expect(pkceStore('tauri')).toBeUndefined();
  });
});

describe('secureTokenStore', () => {
  it('keeps the token in the Keychain/Keystore, device-only and never synced', async () => {
    const store = secureTokenStore('capacitor');
    m.secure.get.mockResolvedValue('rt-1');
    await expect(store.get()).resolves.toBe('rt-1');
    expect(m.secure.get).toHaveBeenCalledWith(
      'tropis.refresh-token',
      false,
      false,
    );

    await store.set('rt-2');
    expect(m.secure.set).toHaveBeenCalledWith(
      'tropis.refresh-token',
      'rt-2',
      false,
      false,
      3,
    );

    await store.clear();
    expect(m.secure.remove).toHaveBeenCalledWith('tropis.refresh-token', false);

    m.secure.get.mockResolvedValue(null);
    await expect(store.get()).resolves.toBeNull();
  });

  it('keeps the token in the OS keyring through the desktop shell', async () => {
    const store = secureTokenStore('tauri');
    m.invoke.mockResolvedValueOnce('rt-1').mockResolvedValue(undefined);
    await expect(store.get()).resolves.toBe('rt-1');
    await store.set('rt-2');
    await store.clear();
    expect(m.invoke.mock.calls).toEqual([
      ['session_token_get'],
      ['session_token_set', { token: 'rt-2' }],
      ['session_token_clear'],
    ]);
  });
});

describe('OAuth in a native shell', () => {
  it('opens the start URL in the system browser', async () => {
    await openInSystemBrowser('capacitor', 'https://api.test/api/auth/google');
    expect(m.browserOpen).toHaveBeenCalledWith({
      url: 'https://api.test/api/auth/google',
    });
    await openInSystemBrowser('tauri', 'https://api.test/api/auth/github');
    expect(m.invoke).toHaveBeenCalledWith('open_oauth_url', {
      url: 'https://api.test/api/auth/github',
    });
  });

  it('reads the code of the callback URL only', () => {
    expect(callbackCode('tropis://auth/callback#code=abc')).toBe('abc');
    expect(callbackCode('tropis://auth/callback?x=1#code=a%2Fb')).toBe('a/b');
    expect(callbackCode('tropis://auth/callback')).toBeNull();
    expect(callbackCode('tropis://auth/callbackx#code=abc')).toBeNull();
    expect(callbackCode('tropis://auth/other#code=abc')).toBeNull();
    expect(callbackCode('https://evil.example/#code=abc')).toBeNull();
  });

  it('Capacitor: takes the launch URL and later deep links once each, closing the browser', async () => {
    m.getLaunchUrl.mockResolvedValue({
      url: 'tropis://auth/callback#code=launch',
    });
    const codes: string[] = [];
    const off = onOAuthCallback('capacitor', (c) => codes.push(c));
    await flush();

    m.appListeners[0]({ url: 'tropis://auth/callback#code=second' });
    m.appListeners[0]({ url: 'tropis://auth/callback#code=second' });
    m.appListeners[0]({ url: 'https://other.example/' });
    expect(codes).toEqual(['launch', 'second']);
    expect(m.browserClose).toHaveBeenCalledTimes(2);

    off();
    m.appListeners[0]({ url: 'tropis://auth/callback#code=late' });
    expect(codes).toEqual(['launch', 'second']);
  });

  it('Capacitor: delivers the launch URL once per process, even to a later subscriber', async () => {
    m.getLaunchUrl.mockResolvedValue({
      url: 'tropis://auth/callback#code=cold-start',
    });
    const codes: string[] = [];
    const off = onOAuthCallback('capacitor', (c) => codes.push(c));
    await flush();
    off();
    onOAuthCallback('capacitor', (c) => codes.push(c));
    await flush();
    expect(codes).toEqual(['cold-start']);
  });

  /** The shell's PendingCallback: `take` hands the value back once. */
  function tauriShell() {
    let slot: string | null = null;
    const listeners: (() => void)[] = [];
    m.listen.mockImplementation((_name: string, fn: () => void) => {
      listeners.push(fn);
      return Promise.resolve(() => undefined);
    });
    m.invoke.mockImplementation((cmd: string) => {
      if (cmd !== 'take_oauth_callback') return Promise.resolve(null);
      const value = slot;
      slot = null;
      return Promise.resolve(value);
    });
    return {
      /** The OS hands the shell a deep link: stored, then announced. */
      deepLink(url: string) {
        slot = url;
        for (const fn of listeners) fn();
      },
      store(url: string) {
        slot = url;
      },
    };
  }

  it('Tauri: listens first, then takes a callback that arrived before', async () => {
    const shell = tauriShell();
    shell.store('tropis://auth/callback#code=pending');
    const codes: string[] = [];
    onOAuthCallback('tauri', (c) => codes.push(c));
    await flush();

    expect(m.listen).toHaveBeenCalledWith(
      'oauth-callback',
      expect.any(Function),
    );
    shell.deepLink('tropis://auth/callback#code=next');
    await flush();
    expect(codes).toEqual(['pending', 'next']);
  });

  // Reproduces the gap: the event's payload was used but the shell kept it,
  // so a later subscription took the same, already used code back.
  it('Tauri: never hands a used code to a later subscription', async () => {
    const shell = tauriShell();
    const first: string[] = [];
    const off = onOAuthCallback('tauri', (c) => first.push(c));
    await flush();
    shell.deepLink('tropis://auth/callback#code=once');
    await flush();
    off();

    const later: string[] = [];
    onOAuthCallback('tauri', (c) => later.push(c));
    await flush();
    expect(first).toEqual(['once']);
    expect(later).toEqual([]);
  });
});

describe('onBackButton', () => {
  it('hears the gesture in the mobile shell only, until it is dropped', async () => {
    const heard = vi.fn();
    onBackButton(heard);
    await flush();
    expect(m.onBack).toBeNull();

    shellGlobals.androidBridge = {};
    const off = onBackButton(heard);
    await flush();
    m.onBack?.({ canGoBack: true });
    expect(heard).toHaveBeenCalledWith(
      expect.objectContaining({ canGoBack: true }),
    );
    off();
    m.onBack?.({ canGoBack: true });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('reportNativeCrash', () => {
  const crash = { type: 'signal 11', stack: 'App +0x1f', at: 1 };

  it('reports what the mobile shell hands over, whenever it does', async () => {
    await reportNativeCrash('capacitor');
    expect(m.reportCrash).not.toHaveBeenCalled();

    m.pluginListeners.get('CrashReports crash')!(crash);

    expect(m.reportCrash).toHaveBeenCalledWith(crash);
  });

  it('reports what the desktop shell kept, and minds no older one', async () => {
    m.invoke.mockResolvedValueOnce(crash);
    await reportNativeCrash('tauri');
    m.invoke.mockRejectedValueOnce(new Error('no such command'));
    await reportNativeCrash('tauri');

    expect(m.reportCrash).toHaveBeenCalledExactlyOnceWith(crash);
  });
});
