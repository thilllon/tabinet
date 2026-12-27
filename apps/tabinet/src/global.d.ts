/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The harness server's origin, set only for `vite build --mode e2e-sync` (scripts/e2e/sync.ts). */
  readonly VITE_E2E_SYNC_API_BASE?: string;
}
