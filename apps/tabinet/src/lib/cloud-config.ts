/**
 * The cloud sync configuration as the running code reads it. Production reads `CLOUD_SYNC` from
 * `src/constants.ts` (configured, so the feature is on); tests swap the getter to switch it off or
 * point it at a fake server without touching the constant the manifest is built from.
 */
import {
  CLOUD_SYNC,
  type CloudSyncConfig,
  cloudSyncConfigured,
  STORE_EXTENSION_ID,
} from '@/constants';

/**
 * Two e2e builds point it at a local server instead, named at build time: the two-profile sync
 * check (`scripts/e2e/sync.ts`, `vite build --mode e2e-sync`, `VITE_E2E_SYNC_API_BASE`) and the
 * account UI checks (`scripts/e2e/account-ui.ts`, the `account-ui` mode,
 * `VITE_TABINET_ACCOUNT_UI_API`, a fake server on 127.0.0.1). Vite drops both branches from every
 * other build, so no request of theirs ever reaches the real server.
 */
const fromConstants = (): CloudSyncConfig =>
  import.meta.env.MODE === 'e2e-sync'
    ? { ...CLOUD_SYNC, apiBase: import.meta.env.VITE_E2E_SYNC_API_BASE ?? '' }
    : import.meta.env.MODE === 'account-ui'
      ? { ...CLOUD_SYNC, apiBase: String(import.meta.env.VITE_TABINET_ACCOUNT_UI_API ?? '') }
      : CLOUD_SYNC;

let source: () => CloudSyncConfig = fromConstants;

/** The configuration in use: the server to talk to and the Google client to sign in with. */
export function cloudSyncConfig(): CloudSyncConfig {
  return source();
}

/** Whether cloud sync is switched on in this build (or in this test). */
export function isCloudSyncEnabled(): boolean {
  return cloudSyncConfigured(source());
}

/** Tests only: read the configuration from `getter`, or from `CLOUD_SYNC` again when omitted. */
export function overrideCloudSyncConfig(getter?: () => CloudSyncConfig): void {
  source = getter ?? fromConstants;
}

/**
 * Whether Google sign-in can work in this copy of the extension. The OAuth client is bound to the
 * store item id, so an unpacked build (another id) is refused by Chrome: Settings says so and
 * disables the button rather than letting the click fail.
 */
export function canSignInHere(extensionId: string = chrome.runtime.id): boolean {
  // The store screenshots (scripts/prepare-registration.ts) and the account UI checks
  // (scripts/e2e/account-ui.ts) are shot from unpacked builds of these modes and must show the
  // store build's Settings; Vite drops this line from every other build.
  if (import.meta.env.MODE === 'store-screenshots' || import.meta.env.MODE === 'account-ui') {
    return true;
  }
  return extensionId === STORE_EXTENSION_ID;
}
