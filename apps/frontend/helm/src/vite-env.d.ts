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
  readonly VITE_RELEASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
