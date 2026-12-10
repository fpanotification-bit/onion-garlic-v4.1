import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShopUserRole } from '../types/shop.ts';

export interface ActiveSession {
  sessionId: string;
  email: string;
  username?: string;
  displayName?: string;
  role: ShopUserRole;
  authMethod: 'google' | 'password';
  issuedAt: number;
  expiresAt: number;
  googleAccessToken?: string;
}

function loadOrCreateSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  const secretFile = path.join(os.tmpdir(), '.onion_shop_session_secret');
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = loadOrCreateSessionSecret();
const PERSISTENT_SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const SESSIONS_ENC_FILE = path.join(os.tmpdir(), '.onion_shop_sessions.enc');

const activeSessions = new Map<string, ActiveSession>();
const revokedSessionIds = new Set<string>();

function getSessionStoreKey(): Buffer {
  return crypto.createHash('sha256').update(`store:${SESSION_SECRET}`).digest();
}

function saveEncryptedSessionStore(): void {
  try {
    const payload = JSON.stringify({
      sessions: Array.from(activeSessions.values()),
      revoked: Array.from(revokedSessionIds).slice(-500),
    });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', getSessionStoreKey(), iv);
    const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const record = JSON.stringify({
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    });
    fs.writeFileSync(SESSIONS_ENC_FILE, record, { mode: 0o600 });
  } catch {
    // ignore transient filesystem errors
  }
}

function loadEncryptedSessionStore(): void {
  try {
    if (!fs.existsSync(SESSIONS_ENC_FILE)) return;
    const raw = fs.readFileSync(SESSIONS_ENC_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { iv?: string; tag?: string; data?: string };
    if (!parsed.iv || !parsed.tag || !parsed.data) return;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getSessionStoreKey(),
      Buffer.from(parsed.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    const store = JSON.parse(decrypted) as {
      sessions?: ActiveSession[];
      revoked?: string[];
    };
    if (Array.isArray(store.revoked)) {
      for (const id of store.revoked) revokedSessionIds.add(id);
    }
    if (Array.isArray(store.sessions)) {
      const now = Date.now();
      for (const s of store.sessions) {
        if (s?.sessionId && !revokedSessionIds.has(s.sessionId) && s.expiresAt > now) {
          activeSessions.set(s.sessionId, s);
        }
      }
    }
  } catch {
    // ignore corrupt/stale session store
  }
}

loadEncryptedSessionStore();

// In-memory bridge token updated when owner authenticates via Google on this server instance
let serverBridgeGoogleToken: { token: string; expiresAt: number; email: string } | null = null;

// Cached Google Service Account OAuth token
let cachedServiceAccountToken: { token: string; expiresAt: number; clientEmail: string } | null =
  null;

// In-memory login failure rate limiter (10 failures / 10 min -> 5 min cooldown)
const loginAttempts = new Map<string, { count: number; firstAt: number; lockedUntil: number }>();

export function setServerGoogleBridgeToken(
  token: string | undefined,
  email: string
): void {
  if (!token) return;
  serverBridgeGoogleToken = {
    token,
    email: email.toLowerCase().trim(),
    expiresAt: Date.now() + 55 * 60 * 1000,
  };
}

export function getServerGoogleBridgeToken(): string | null {
  if (!serverBridgeGoogleToken) return null;
  if (Date.now() > serverBridgeGoogleToken.expiresAt) {
    serverBridgeGoogleToken = null;
    return null;
  }
  return serverBridgeGoogleToken.token;
}

export function clearServerGoogleBridgeToken(): void {
  serverBridgeGoogleToken = null;
}

export function checkLoginRateLimit(key: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const rec = loginAttempts.get(key);
  if (!rec) return { allowed: true, retryAfterSec: 0 };
  const now = Date.now();
  if (rec.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((rec.lockedUntil - now) / 1000) };
  }
  if (now - rec.firstAt > 10 * 60 * 1000) {
    loginAttempts.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(key: string): void {
  const now = Date.now();
  const existing = loginAttempts.get(key);
  if (!existing || now - existing.firstAt > 10 * 60 * 1000) {
    loginAttempts.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
    return;
  }
  const nextCount = existing.count + 1;
  loginAttempts.set(key, {
    count: nextCount,
    firstAt: existing.firstAt,
    lockedUntil: nextCount >= 10 ? now + 5 * 60 * 1000 : 0,
  });
}

export function clearLoginFailures(key: string): void {
  loginAttempts.delete(key);
}

export function normalizeUsername(raw: unknown): string {
  return String(raw || '').trim().toLowerCase();
}

export function validateUsername(username: string): string | null {
  if (username.length < 3 || username.length > 40) {
    return 'ชื่อผู้ใช้ (Username) ต้องมีความยาว 3–40 ตัวอักษร';
  }
  if (!/^[a-z0-9._@-]+$/.test(username)) {
    return 'ชื่อผู้ใช้ใช้ได้เฉพาะตัวอักษรภาษาอังกฤษ ตัวเลข และ . _ @ - เท่านั้น';
  }
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < 6 || password.length > 128) {
    return 'รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร (สูงสุด 128 ตัวอักษร)';
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hexHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function getEnvAdminCredentials(): { username: string; passcode: string } | null {
  const passcode = process.env.SHOP_ADMIN_PASSCODE?.trim();
  if (!passcode) return null;
  const username = (process.env.SHOP_ADMIN_USERNAME || 'admin').trim().toLowerCase();
  return { username: username || 'admin', passcode };
}

export function verifyEnvPasscode(inputPasscode: string, expectedPasscode: string): boolean {
  const a = crypto.createHash('sha256').update(inputPasscode).digest();
  const b = crypto.createHash('sha256').update(expectedPasscode).digest();
  return crypto.timingSafeEqual(a, b);
}

interface ServiceAccountConfig {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export function getServiceAccountInfo(): { configured: boolean; clientEmail: string } {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return { configured: false, clientEmail: '' };
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccountConfig>;
    if (parsed.client_email && parsed.private_key) {
      return { configured: true, clientEmail: parsed.client_email };
    }
  } catch {
    // ignore malformed JSON
  }
  return { configured: false, clientEmail: '' };
}

export async function getServiceAccountAccessToken(): Promise<string | null> {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;

  let cfg: ServiceAccountConfig;
  try {
    cfg = JSON.parse(raw) as ServiceAccountConfig;
  } catch {
    return null;
  }
  if (!cfg.client_email || !cfg.private_key) return null;

  if (
    cachedServiceAccountToken &&
    cachedServiceAccountToken.clientEmail === cfg.client_email &&
    Date.now() < cachedServiceAccountToken.expiresAt - 60_000
  ) {
    return cachedServiceAccountToken.token;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = cfg.token_uri || 'https://oauth2.googleapis.com/token';
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: cfg.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file',
      aud: tokenUri,
      exp: nowSec + 3600,
      iat: nowSec,
    })
  ).toString('base64url');

  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(cfg.private_key.replace(/\\n/g, '\n')).toString('base64url');
  const assertion = `${signingInput}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    return null;
  }
  const tokenJson = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!tokenJson.access_token) return null;

  cachedServiceAccountToken = {
    token: tokenJson.access_token,
    expiresAt: Date.now() + Number(tokenJson.expires_in || 3600) * 1000,
    clientEmail: cfg.client_email,
  };
  return tokenJson.access_token;
}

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
  _timeoutMinutes = 480,
  googleAccessToken?: string,
  options?: {
    username?: string;
    displayName?: string;
    role?: ShopUserRole;
    authMethod?: 'google' | 'password';
  }
): {
  token: string;
  expiresAt: number;
} {
  const sessionId = crypto.randomUUID();
  const issuedAt = Date.now();
  const expiresAt = issuedAt + PERSISTENT_SESSION_TTL_MS;

  activeSessions.set(sessionId, {
    sessionId,
    email: email.toLowerCase().trim(),
    username: options?.username,
    displayName: options?.displayName,
    role: options?.role || 'owner',
    authMethod: options?.authMethod || 'google',
    issuedAt,
    expiresAt,
    googleAccessToken,
  });
  saveEncryptedSessionStore();

  const payload = Buffer.from(
    JSON.stringify({
      sid: sessionId,
      email: email.toLowerCase().trim(),
      uname: options?.username,
      dname: options?.displayName,
      role: options?.role || 'owner',
      auth: options?.authMethod || 'google',
      iat: issuedAt,
      exp: expiresAt,
    })
  ).toString('base64url');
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
    session.expiresAt = Date.now() + PERSISTENT_SESSION_TTL_MS;
    saveEncryptedSessionStore();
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
      uname?: string;
      dname?: string;
      role?: ShopUserRole;
      auth?: 'google' | 'password';
      iat?: number;
      exp?: number;
    };
    if (!parsed.sid || !parsed.email || !parsed.exp) return null;
    if (revokedSessionIds.has(parsed.sid)) return null;

    const session = activeSessions.get(parsed.sid);
    if (session) {
      session.expiresAt = Date.now() + PERSISTENT_SESSION_TTL_MS;
      return session;
    }

    // Reconstruct verified unrevoked session after server restart
    const restored: ActiveSession = {
      sessionId: parsed.sid,
      email: parsed.email.toLowerCase().trim(),
      username: parsed.uname,
      displayName: parsed.dname,
      role: parsed.role === 'staff' ? 'staff' : 'owner',
      authMethod: parsed.auth === 'password' ? 'password' : 'google',
      issuedAt: Number(parsed.iat || Date.now()),
      expiresAt: Date.now() + PERSISTENT_SESSION_TTL_MS,
    };
    activeSessions.set(parsed.sid, restored);
    saveEncryptedSessionStore();
    return restored;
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
      revokedSessionIds.add(parsed.sid);
      activeSessions.delete(parsed.sid);
      saveEncryptedSessionStore();
    }
  } catch {
    // ignore
  }
}

export function isOwnerEmailAllowed(email: string, _sheetOwnerEmail?: string): boolean {
  const normalized = email.toLowerCase().trim();
  return Boolean(normalized);
}
