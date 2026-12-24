/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_RPC_URL?: string;
  readonly VITE_ADMIN_RPC_URL?: string;
  readonly VITE_WS_URL?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_SITE_URL?: string;
  readonly VITE_TENANT_ID?: string;
  readonly VITE_OTLP_URL?: string;
  readonly VITE_TRACES_SAMPLE_RATIO?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  readonly VITE_OAUTH_PROVIDERS?: string;
  readonly VITE_TOOL_URLS?: string;
  readonly VITE_RELEASE?: string;
  readonly VITE_STORE_URL?: string;
  /** From the root package.json (vite.config.ts). */
  readonly VITE_APP_VERSION: string;
  /** 'true' in the image: the endpoints come from /config.js. */
  readonly VITE_RUNTIME_CONFIG?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  /** Set by /config.js in the image; undefined everywhere else. */
  __TROPIS_CONFIG__?: Partial<Record<string, string>>;
}
