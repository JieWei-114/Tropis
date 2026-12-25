/** The mobile shell's plugins, as one chunk only that shell loads (native.ts). */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { CrashReport } from './telemetry';

export { App } from '@capacitor/app';
export { Browser } from '@capacitor/browser';
export {
  KeychainAccess,
  SecureStorage,
} from '@aparajita/capacitor-secure-storage';

/** The app's own plugin: CrashReportsPlugin in android/ and ios/. */
export const CrashReports = registerPlugin<{
  addListener(
    event: 'crash',
    onCrash: (crash: CrashReport) => void,
  ): Promise<PluginListenerHandle>;
}>('CrashReports');
