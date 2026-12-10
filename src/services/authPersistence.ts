import type { ShopUserRole } from '../types/shop';

const AUTH_SESSION_STORAGE_KEY = 'onion_shop_auth_session_v1';

export interface PersistedAuthSession {
  sessionToken: string;
  email: string;
  name?: string;
  username?: string;
  role?: ShopUserRole;
  authMethod?: 'google' | 'password';
  spreadsheetId?: string;
  googleAccessToken?: string;
  expiresAt: number;
}

export function saveAuthSession(session: PersistedAuthSession): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

export function loadAuthSession(): PersistedAuthSession | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAuthSession>;
    if (!parsed || !parsed.email || !parsed.sessionToken) return null;
    return {
      sessionToken: String(parsed.sessionToken),
      email: String(parsed.email),
      name: parsed.name ? String(parsed.name) : undefined,
      username: parsed.username ? String(parsed.username) : undefined,
      role: parsed.role === 'staff' ? 'staff' : 'owner',
      authMethod: parsed.authMethod === 'password' ? 'password' : 'google',
      spreadsheetId: parsed.spreadsheetId ? String(parsed.spreadsheetId) : undefined,
      googleAccessToken: parsed.googleAccessToken ? String(parsed.googleAccessToken) : undefined,
      expiresAt: Number(parsed.expiresAt || Date.now() + 365 * 24 * 60 * 60 * 1000),
    };
  } catch {
    return null;
  }
}

export function updateSavedAuthSession(patch: Partial<PersistedAuthSession>): void {
  const existing = loadAuthSession();
  if (!existing) return;
  saveAuthSession({ ...existing, ...patch });
}

export function clearAuthSession(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
}
