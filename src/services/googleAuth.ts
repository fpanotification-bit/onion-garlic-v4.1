import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { DEFAULT_CONNECT_EMAIL } from '../config/spreadsheetConfig';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

export const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
];

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({
  prompt: 'consent select_account',
  include_granted_scopes: 'true',
});

const INSUFFICIENT_SCOPES_MESSAGE =
  'ยังไม่ได้อนุญาตสิทธิ์เข้าถึง Google Sheets และ Google Drive ครบถ้วน กรุณากด "Sign in with Google" อีกครั้ง แล้วติ๊กถูก (✓) ช่องอนุญาตทั้งหมดในหน้าต่างของ Google';

async function verifyGrantedScopes(accessToken: string): Promise<void> {
  try {
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
    );
    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        throw new Error('โทเค็น Google ไม่ถูกต้องหรือหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
      }
      return;
    }
    const info = (await res.json()) as { scope?: string };
    const granted = new Set((info.scope || '').split(/\s+/).filter(Boolean));
    const missing = SCOPES.filter((s) => !granted.has(s));
    if (missing.length > 0) {
      throw new Error(INSUFFICIENT_SCOPES_MESSAGE);
    }
  } catch (err: unknown) {
    if (err instanceof Error && (err.message === INSUFFICIENT_SCOPES_MESSAGE || err.message.includes('โทเค็น Google'))) {
      throw err;
    }
    // Ignore transient network errors on tokeninfo; downstream API calls will validate
  }
}

let isSigningIn = false;
// In-memory only: never persisted in localStorage or sessionStorage
let cachedGoogleAccessToken: string | null = null;
let cachedFirebaseUser: User | null = null;

export const initGoogleAuth = (
  onAuthSuccess?: (user: User, accessToken: string) => void,
  onAuthMissing?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    cachedFirebaseUser = user;
    if (user) {
      if (cachedGoogleAccessToken) {
        onAuthSuccess?.(user, cachedGoogleAccessToken);
      } else if (!isSigningIn) {
        cachedGoogleAccessToken = null;
        onAuthMissing?.();
      }
    } else {
      cachedGoogleAccessToken = null;
      onAuthMissing?.();
    }
  });
};

export const googleSignIn = async (
  loginHint: string = DEFAULT_CONNECT_EMAIL
): Promise<{
  user: User;
  accessToken: string;
  idToken: string;
}> => {
  try {
    isSigningIn = true;
    const customParams: Record<string, string> = {
      prompt: 'consent select_account',
      include_granted_scopes: 'true',
    };
    const trimmedHint = loginHint.trim();
    if (trimmedHint) {
      customParams.login_hint = trimmedHint;
    }
    provider.setCustomParameters(customParams);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('ไม่ได้รับสิทธิ์การเข้าถึง Google Sheets กรุณาลองใหม่อีกครั้ง');
    }
    await verifyGrantedScopes(credential.accessToken);
    cachedGoogleAccessToken = credential.accessToken;
    cachedFirebaseUser = result.user;
    const idToken = await result.user.getIdToken();
    return { user: result.user, accessToken: credential.accessToken, idToken };
  } catch (err) {
    cachedGoogleAccessToken = null;
    try {
      await auth.signOut();
    } catch {
      // ignore
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
};

export const getGoogleAccessToken = (): string | null => cachedGoogleAccessToken;

export const getCachedGoogleUser = (): {
  email: string;
  displayName: string | null;
  photoURL: string | null;
} | null => {
  const u = cachedFirebaseUser || auth.currentUser;
  if (!u || !u.email) return null;
  return {
    email: u.email.toLowerCase().trim(),
    displayName: u.displayName,
    photoURL: u.photoURL,
  };
};

export const getFirebaseIdToken = async (): Promise<string | undefined> => {
  if (!cachedFirebaseUser) return undefined;
  return cachedFirebaseUser.getIdToken();
};

export const signOutGoogle = async (): Promise<void> => {
  cachedGoogleAccessToken = null;
  cachedFirebaseUser = null;
  await auth.signOut();
};
