export interface DemoEnvLike {
  DEV?: boolean;
  PROD?: boolean;
  VITE_ENABLE_DEMO_MODE?: string | boolean;
}

export const DEMO_ACTIVE_KEY = 'mz_demo_active';

/**
 * Demo mode is permanently disabled for clean production release.
 * All workspaces operate strictly against live authenticated Firestore records.
 */
export function isDemoModeAllowed(_env?: DemoEnvLike): boolean {
  return false;
}

export function isDemoQueryParamPresent(_search?: string): boolean {
  return false;
}

export function isDemoModeActive(
  _env?: DemoEnvLike,
  _search?: string,
  _storageFlag?: string | null
): boolean {
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(DEMO_ACTIVE_KEY);
    } catch {
      // Ignore storage access errors in restricted browsing contexts
    }
  }
  return false;
}

export function setDemoModeSessionFlag(_active: boolean) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(DEMO_ACTIVE_KEY);
  } catch {
    // Ignore storage access errors in restricted browsing contexts
  }
}
