import { auth } from '../firebase.ts';

/**
 * Shared client fetch helper for Express /api/* endpoints.
 * Automatically attaches the current signed-in Firebase ID token as Bearer auth
 * without storing or logging tokens anywhere.
 */
export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function apiFetch(
  input: string,
  init: RequestInit = {},
  options?: { requireAuth?: boolean; forceRefreshToken?: boolean }
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const token = await getFirebaseIdToken(Boolean(options?.forceRefreshToken));
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  } else if (options?.requireAuth !== false) {
    throw new Error('Please sign in with a verified account to use this feature.');
  }

  return fetch(input, {
    ...init,
    headers,
  });
}
