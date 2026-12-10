import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface ActiveSession {
  sessionId: string;
  email: string;
  issuedAt: number;
  expiresAt: number;
  googleAccessToken?: string;
}

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const activeSessions = new Map<string, ActiveSession>();

function getFirebaseApiKey(): string {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return parsed.apiKey || '';
    }
  } catch {
    // ignore
  }
  return '';
}

export async function verifyGoogleIdentity(
  firebaseIdToken: string | undefined,
  googleAccessToken: string | undefined
): Promise<{ email: string; name: string; picture: string } | null> {
  // 1. Verify Firebase ID Token via Identity Toolkit if provided
  if (firebaseIdToken) {
    const apiKey = getFirebaseApiKey();
    if (apiKey) {
      const res = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: firebaseIdToken }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          users?: Array<{
            email?: string;
            emailVerified?: boolean;
            displayName?: string;
            photoUrl?: string;
          }>;
        };
        const user = data.users?.[0];
        if (user?.email && user.emailVerified !== false) {
          return {
            email: user.email.toLowerCase().trim(),
            name: user.displayName || user.email,
            picture: user.photoUrl || '',
          };
        }
      }
    }
  }

  // 2. Fallback verification via Google OAuth2 userinfo with access token
  if (googleAccessToken) {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${googleAccessToken}` },
    });
    if (res.ok) {
      const info = (await res.json()) as {
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };
      if (info.email && info.email_verified !== false) {
        return {
          email: info.email.toLowerCase().trim(),
          name: info.name || info.email,
          picture: info.picture || '',
        };
      }
    }
  }

  return null;
}

export function createSessionToken(
  email: string,
  timeoutMinutes = 480,
  googleAccessToken?: string
): {
  token: string;
  expiresAt: number;
} {
  const sessionId = crypto.randomUUID();
  const issuedAt = Date.now();
  const clampedMinutes = Math.max(15, Math.min(1440, Number(timeoutMinutes) || 480));
  const expiresAt = issuedAt + clampedMinutes * 60 * 1000;

  activeSessions.set(sessionId, {
    sessionId,
    email: email.toLowerCase().trim(),
    issuedAt,
    expiresAt,
    googleAccessToken,
  });

  const payload = Buffer.from(JSON.stringify({ sid: sessionId, email, exp: expiresAt })).toString(
    'base64url'
  );
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    expiresAt,
  };
}

export function updateSessionGoogleToken(sessionId: string, googleAccessToken: string): void {
  const session = activeSessions.get(sessionId);
  if (session && googleAccessToken) {
    session.googleAccessToken = googleAccessToken;
  }
}

export function verifySessionToken(token: string | undefined): ActiveSession | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sid?: string;
      email?: string;
      exp?: number;
    };
    if (!parsed.sid || !parsed.exp) return null;
    const session = activeSessions.get(parsed.sid);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      activeSessions.delete(parsed.sid);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string | undefined): void {
  if (!token) return;
  const parts = token.split('.');
  if (parts.length !== 2) return;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      sid?: string;
    };
    if (parsed.sid) {
      activeSessions.delete(parsed.sid);
    }
  } catch {
    // ignore
  }
}

export function isOwnerEmailAllowed(email: string, sheetOwnerEmail?: string): boolean {
  const normalized = email.toLowerCase().trim();
  const envOwner = process.env.OWNER_EMAIL?.trim().toLowerCase();
  if (envOwner) {
    return normalized === envOwner;
  }
  if (sheetOwnerEmail && sheetOwnerEmail.trim().length > 0) {
    return normalized === sheetOwnerEmail.trim().toLowerCase();
  }
  return true;
}
