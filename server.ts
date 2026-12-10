import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  checkLoginRateLimit,
  clearLoginFailures,
  clearServerGoogleBridgeToken,
  createSessionToken,
  getEnvAdminCredentials,
  getServerGoogleBridgeToken,
  getServiceAccountAccessToken,
  getServiceAccountInfo,
  hashPassword,
  isOwnerEmailAllowed,
  normalizeUsername,
  recordLoginFailure,
  revokeSessionToken,
  setServerGoogleBridgeToken,
  updateSessionGoogleToken,
  validatePassword,
  validateUsername,
  verifyEnvPasscode,
  verifyGoogleIdentity,
  verifyPassword,
  verifySessionToken,
} from './src/server/authService.ts';
import { DEFAULT_SPREADSHEET_ID } from './src/config/spreadsheetConfig.ts';
import {
  appendAuditLog,
  appendRows,
  deleteRowById,
  ensureSpreadsheetInitialized,
  findAppSpreadsheet,
  parseSpreadsheetId,
  readAllSheetDataRaw,
  rowFromRecord,
  SHEET_TABS,
  type TabName,
  updateRowById,
  upsertSettingValue,
  withSheetLock,
} from './src/server/sheetsService.ts';
import type {
  Bill,
  Claim,
  ClaimStatus,
  Collection,
  CollectionMethod,
  CollectionStatus,
  Customer,
  DuplicatePolicy,
  Expense,
  LegacyImportResult,
  Load,
  Product,
  Purchase,
  ShopUserRecord,
  ShopUserRole,
  ShopUserSummary,
  Supplier,
} from './src/types/shop.ts';
import {
  computeBillsWithCollections,
  getAvailableStockForProduct,
  normalizeDateISO,
  round2,
  round3,
} from './src/utils/calculations.ts';

const PORT = Number(process.env.PORT || 3000);
const ownerSpreadsheets = new Map<
  string,
  { spreadsheetId: string; spreadsheetUrl: string; customSelected?: boolean }
>();

interface AuthedRequest extends Request {
  ownerEmail?: string;
  userRole?: ShopUserRole;
  authMethod?: 'google' | 'password';
  username?: string;
  displayName?: string;
  googleAccessToken?: string;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
}

function getBearerToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return undefined;
}

function extractCookieValue(req: Request, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  const pairs = raw.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return pair.slice(idx + 1).trim();
      }
    }
  }
  return undefined;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https');
  const attrs = [
    `shop_session=${encodeURIComponent(token)}`,
    'Path=/',
    'Max-Age=31536000',
    'HttpOnly',
    isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https');
  const attrs = [
    'shop_session=',
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function extractSessionToken(req: Request): string | undefined {
  const headerToken = req.headers['x-session-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const bodyToken = req.body?.sessionToken;
  if (typeof bodyToken === 'string' && bodyToken.trim()) {
    return bodyToken.trim();
  }
  const bearer = getBearerToken(req);
  if (bearer) return bearer;
  const cookieToken = extractCookieValue(req, 'shop_session');
  if (cookieToken && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return undefined;
}

function extractGoogleToken(req: Request, allowBearer = false): string {
  const encodedBodyToken = req.body?.gt;
  if (typeof encodedBodyToken === 'string' && encodedBodyToken.trim()) {
    try {
      const decoded = Buffer.from(encodedBodyToken.trim(), 'base64').toString('utf8').trim();
      if (decoded) return decoded;
    } catch {
      // ignore
    }
  }
  const headerToken = req.headers['x-google-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const bodyToken = req.body?.googleAccessToken;
  if (typeof bodyToken === 'string' && bodyToken.trim()) {
    return bodyToken.trim();
  }
  if (allowBearer) {
    const bearer = getBearerToken(req);
    if (bearer) return bearer;
  }
  return '';
}

async function resolveOwnerSpreadsheet(
  email: string,
  googleAccessToken: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
  const configuredId = parseSpreadsheetId(DEFAULT_SPREADSHEET_ID);
  const cached = ownerSpreadsheets.get(email);
  if (cached && (cached.customSelected || !configuredId || cached.spreadsheetId === configuredId)) {
    return cached;
  }
  if (!configuredId) {
    const found = await findAppSpreadsheet(googleAccessToken);
    if (found) {
      ownerSpreadsheets.set(email, found);
      return found;
    }
  }
  const init = await ensureSpreadsheetInitialized(googleAccessToken, email, configuredId || undefined);
  const info = { spreadsheetId: init.spreadsheetId, spreadsheetUrl: init.spreadsheetUrl };
  ownerSpreadsheets.set(email, info);
  return info;
}

async function resolveServerSheetAccessToken(
  providedGoogleToken?: string,
  sessionGoogleToken?: string
): Promise<string> {
  if (providedGoogleToken) return providedGoogleToken;
  if (sessionGoogleToken) return sessionGoogleToken;
  const bridge = getServerGoogleBridgeToken();
  if (bridge) return bridge;
  const saToken = await getServiceAccountAccessToken();
  if (saToken) return saToken;
  return '';
}

async function requireOwnerSession(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const sessionToken = extractSessionToken(req);
    const session = verifySessionToken(sessionToken);
    if (!session) {
      res.status(401).json({ error: 'เซสชันหมดอายุหรือยังไม่ได้เข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่' });
      return;
    }

    const providedGoogleToken = extractGoogleToken(req, false);
    if (providedGoogleToken && providedGoogleToken !== session.googleAccessToken) {
      updateSessionGoogleToken(session.sessionId, providedGoogleToken);
      if (session.authMethod === 'google') {
        setServerGoogleBridgeToken(providedGoogleToken, session.email);
      }
    }
    const googleAccessToken = await resolveServerSheetAccessToken(
      providedGoogleToken,
      session.googleAccessToken
    );
    if (!googleAccessToken) {
      res.status(401).json({ error: 'ไม่พบสิทธิ์เชื่อมต่อ Google Sheets กรุณาเข้าสู่ระบบใหม่อีกครั้ง' });
      return;
    }

    const sheet = await resolveOwnerSpreadsheet(session.email, googleAccessToken);
    req.ownerEmail = session.email;
    req.userRole = session.role;
    req.authMethod = session.authMethod;
    req.username = session.username;
    req.displayName = session.displayName;
    req.googleAccessToken = googleAccessToken;
    req.spreadsheetId = sheet.spreadsheetId;
    req.spreadsheetUrl = sheet.spreadsheetUrl;
    next();
  } catch (err: unknown) {
    const e = err as Error & { status?: number };
    const status = e.status === 401 || e.status === 403 ? e.status : 500;
    res.status(status).json({ error: e.message || 'ตรวจสอบสิทธิ์ไม่สำเร็จ' });
  }
}

function requireOwnerRole(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (req.userRole !== 'owner') {
    res.status(403).json({ error: 'สิทธิ์นี้เฉพาะผู้ดูแล/เจ้าของร้าน (Owner) เท่านั้น' });
    return;
  }
  next();
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '12mb' }));

  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // Allow POST-tunneled update/delete routes so JSON body tokens work cleanly across proxies
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (req.method === 'POST') {
      const qIdx = req.url.indexOf('?');
      const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
      if (/^\/api\/shop\/[a-z-]+\/[^/]+\/delete$/.test(req.path)) {
        req.method = 'DELETE';
        req.url = req.path.replace(/\/delete$/, '') + query;
      } else if (
        /^\/api\/shop\/settings\/update$/.test(req.path) ||
        /^\/api\/shop\/[a-z-]+\/[^/]+\/update$/.test(req.path)
      ) {
        req.method = 'PUT';
        req.url = req.path.replace(/\/update$/, '') + query;
      }
    }
    next();
  });

  // =========================================================================
  // AUTH ROUTES (GOOGLE EMAIL-ONLY, NO PASSWORD)
  // =========================================================================
  app.post('/api/auth/google-login', async (req: Request, res: Response) => {
    try {
      const googleToken = extractGoogleToken(req, true);
      const firebaseIdToken =
        typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : undefined;

      if (!googleToken) {
        res.status(400).json({ error: 'กรุณาอนุญาตการเชื่อมต่อ Google Sheets' });
        return;
      }

      const identity = await verifyGoogleIdentity(firebaseIdToken, googleToken);
      if (!identity) {
        res.status(401).json({ error: 'ไม่สามารถยืนยันบัญชี Google ได้' });
        return;
      }

      const requestedSpreadsheetId =
        typeof req.body?.spreadsheetId === 'string' ? req.body.spreadsheetId.trim() : undefined;

      const sheetInit = await withSheetLock(`init_${identity.email}`, async () => {
        return ensureSpreadsheetInitialized(
          googleToken,
          identity.email,
          requestedSpreadsheetId
        );
      });

      const { data } = await readAllSheetDataRaw(
        googleToken,
        sheetInit.spreadsheetId,
        sheetInit.spreadsheetUrl
      );

      ownerSpreadsheets.set(identity.email, {
        spreadsheetId: sheetInit.spreadsheetId,
        spreadsheetUrl: sheetInit.spreadsheetUrl,
        customSelected: Boolean(requestedSpreadsheetId),
      });

      const session = createSessionToken(
        identity.email,
        data.settings.sessionTimeoutMinutes,
        googleToken,
        {
          displayName: identity.name,
          role: 'owner',
          authMethod: 'google',
        }
      );
      setServerGoogleBridgeToken(googleToken, identity.email);

      await appendAuditLog(googleToken, sheetInit.spreadsheetId, {
        action: 'OWNER_LOGIN',
        entityType: 'Auth',
        entityId: identity.email,
        summary: 'เข้าสู่ระบบด้วยอีเมล Google สำเร็จ',
        actorEmail: identity.email,
        detailsJson: '{}',
      });

      setSessionCookie(req, res, session.token);
      res.json({
        sessionToken: session.token,
        expiresAt: session.expiresAt,
        email: identity.email,
        name: identity.name,
        picture: identity.picture,
        role: 'owner',
        authMethod: 'google',
        spreadsheetId: sheetInit.spreadsheetId,
        createdNewSpreadsheet: sheetInit.createdNew,
      });
    } catch (err: unknown) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'เข้าสู่ระบบด้วย Google ไม่สำเร็จ' });
    }
  });

  const handlePasswordStatus = async (req: Request, res: Response) => {
    try {
      const providedGoogleToken = extractGoogleToken(req, true);
      if (providedGoogleToken) {
        const firebaseIdToken =
          typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : undefined;
        const identity = await verifyGoogleIdentity(firebaseIdToken, providedGoogleToken);
        if (!identity || !isOwnerEmailAllowed(identity.email)) {
          res.status(403).json({ error: 'บัญชี Google นี้ไม่ได้รับอนุญาตให้เข้าถึงไฟล์ร้าน' });
          return;
        }
        setServerGoogleBridgeToken(providedGoogleToken, identity.email);
      }

      const saInfo = getServiceAccountInfo();
      const saToken = saInfo.configured ? await getServiceAccountAccessToken() : null;
      const bridgeToken = providedGoogleToken || getServerGoogleBridgeToken();
      const activeToken = saToken || bridgeToken || '';
      const envAdmin = getEnvAdminCredentials();
      const requestedSheetId =
        typeof req.body?.spreadsheetId === 'string'
          ? req.body.spreadsheetId.trim()
          : typeof req.query?.spreadsheetId === 'string'
            ? String(req.query.spreadsheetId).trim()
            : '';

      let userCount = 0;
      let needsInitialSetup = false;
      let sheetReadOk = false;

      if (activeToken) {
        try {
          const targetId = parseSpreadsheetId(
            requestedSheetId || DEFAULT_SPREADSHEET_ID
          );
          if (targetId) {
            const { shopUsers } = await readAllSheetDataRaw(activeToken, targetId);
            userCount = shopUsers.filter((u) => u.active).length;
            sheetReadOk = true;
            needsInitialSetup = !envAdmin && shopUsers.length === 0;
          }
        } catch {
          // If reading fails (e.g., sheet not shared with service account yet), keep safe defaults
          sheetReadOk = false;
        }
      }

      res.json({
        hasServiceAccount: saInfo.configured && Boolean(saToken),
        serviceAccountEmail: saInfo.clientEmail,
        hasGoogleAccess: Boolean(activeToken) && (sheetReadOk || Boolean(bridgeToken)),
        hasEnvPasscode: Boolean(envAdmin),
        needsInitialSetup,
        userCount,
      });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message || 'ตรวจสอบสถานะระบบไม่สำเร็จ' });
    }
  };
  app.get('/api/auth/password-status', handlePasswordStatus);
  app.post('/api/auth/password-status', handlePasswordStatus);

  app.post('/api/auth/setup-password', async (req: Request, res: Response) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rl = checkLoginRateLimit(`setup:${clientIp}`);
    if (!rl.allowed) {
      res.status(429).json({
        error: `พยายามหลายครั้งเกินไป กรุณารออีก ${rl.retryAfterSec} วินาที`,
      });
      return;
    }

    try {
      const envAdmin = getEnvAdminCredentials();
      if (envAdmin) {
        res.status(403).json({
          error: 'ระบบตั้งค่ารหัสผ่านผู้ดูแลผ่านตัวแปรสภาพแวดล้อมแล้ว ไม่สามารถตั้งค่าซ้ำได้',
        });
        return;
      }

      const username = normalizeUsername(req.body?.username);
      const displayName = String(req.body?.displayName || '').trim() || username;
      const password = String(req.body?.password || '');
      const requestedSpreadsheetId =
        typeof req.body?.spreadsheetId === 'string' ? req.body.spreadsheetId.trim() : undefined;

      const uErr = validateUsername(username);
      if (uErr) {
        res.status(400).json({ error: uErr });
        return;
      }
      const pErr = validatePassword(password);
      if (pErr) {
        res.status(400).json({ error: pErr });
        return;
      }

      const providedGoogleToken = extractGoogleToken(req, true);
      let actorEmail = process.env.OWNER_EMAIL?.trim().toLowerCase() || '';
      if (providedGoogleToken) {
        const firebaseIdToken =
          typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : undefined;
        const identity = await verifyGoogleIdentity(firebaseIdToken, providedGoogleToken);
        if (!identity || !isOwnerEmailAllowed(identity.email)) {
          res.status(403).json({ error: 'บัญชี Google นี้ไม่ได้รับอนุญาตให้ตั้งค่าร้าน' });
          return;
        }
        actorEmail = identity.email;
        setServerGoogleBridgeToken(providedGoogleToken, identity.email);
      }

      const googleToken = await resolveServerSheetAccessToken(providedGoogleToken);
      if (!googleToken) {
        res.status(400).json({
          error:
            'ยังไม่ได้เชื่อมต่อสิทธิ์ Google Sheets กรุณากดอนุญาตสิทธิ์ Google Sheets ครั้งแรก หรือตั้งค่า Service Account',
          requiresGoogleBridge: true,
        });
        return;
      }

      const sheetInit = await withSheetLock(`setup_${requestedSpreadsheetId || 'default'}`, () =>
        ensureSpreadsheetInitialized(googleToken, actorEmail || 'owner@shop.local', requestedSpreadsheetId)
      );

      const createdResult = await withSheetLock(sheetInit.spreadsheetId, async () => {
        const { data, shopUsers } = await readAllSheetDataRaw(
          googleToken,
          sheetInit.spreadsheetId,
          sheetInit.spreadsheetUrl
        );

        if (shopUsers.length > 0) {
          return {
            error: 'มีบัญชีผู้ดูแลในระบบแล้ว กรุณาเข้าสู่ระบบด้วย Username และ Password',
            status: 403 as const,
          };
        }

        const effectiveEmail =
          actorEmail || data.settings.ownerEmail || `${username}@shop.local`;
        const now = new Date().toISOString();
        const firstUser: ShopUserRecord = {
          id: makeId('usr'),
          username,
          displayName,
          role: 'owner',
          active: true,
          passwordHash: hashPassword(password),
          createdAt: now,
          updatedAt: now,
        };

        await upsertSettingValue(
          googleToken,
          sheetInit.spreadsheetId,
          'shopUsers',
          JSON.stringify([firstUser])
        );

        if (!data.settings.ownerEmail && actorEmail) {
          await upsertSettingValue(googleToken, sheetInit.spreadsheetId, 'ownerEmail', actorEmail);
        }

        await appendAuditLog(googleToken, sheetInit.spreadsheetId, {
          action: 'SETUP_PASSWORD_ADMIN',
          entityType: 'Auth',
          entityId: firstUser.id,
          summary: `ตั้งค่าบัญชีผู้ดูแล ${firstUser.username} บน Google Sheets สำเร็จ`,
          actorEmail: `${firstUser.username} (${effectiveEmail})`,
          detailsJson: JSON.stringify({ username: firstUser.username, role: firstUser.role }),
        });

        return {
          status: 200 as const,
          user: firstUser,
          email: effectiveEmail,
          timeoutMinutes: data.settings.sessionTimeoutMinutes,
        };
      });

      if ('error' in createdResult) {
        recordLoginFailure(`setup:${clientIp}`);
        res.status(createdResult.status).json({ error: createdResult.error });
        return;
      }

      clearLoginFailures(`setup:${clientIp}`);
      ownerSpreadsheets.set(createdResult.email, {
        spreadsheetId: sheetInit.spreadsheetId,
        spreadsheetUrl: sheetInit.spreadsheetUrl,
        customSelected: Boolean(requestedSpreadsheetId),
      });

      const session = createSessionToken(
        createdResult.email,
        createdResult.timeoutMinutes,
        providedGoogleToken || undefined,
        {
          username: createdResult.user.username,
          displayName: createdResult.user.displayName,
          role: 'owner',
          authMethod: 'password',
        }
      );

      res.json({
        sessionToken: session.token,
        expiresAt: session.expiresAt,
        email: createdResult.email,
        name: createdResult.user.displayName,
        picture: '',
        username: createdResult.user.username,
        role: 'owner',
        authMethod: 'password',
        spreadsheetId: sheetInit.spreadsheetId,
        createdNewSpreadsheet: sheetInit.createdNew,
      });
    } catch (err: unknown) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'ตั้งค่าบัญชีผู้ใช้ไม่สำเร็จ' });
    }
  });

  app.post('/api/auth/password-login', async (req: Request, res: Response) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const username = normalizeUsername(req.body?.username);
    const rateKey = `pwd:${clientIp}:${username || 'anon'}`;
    const rl = checkLoginRateLimit(rateKey);
    if (!rl.allowed) {
      res.status(429).json({
        error: `พยายามเข้าสู่ระบบผิดพลาดหลายครั้ง กรุณารออีก ${rl.retryAfterSec} วินาที`,
      });
      return;
    }

    try {
      const password = String(req.body?.password || '');
      const requestedSpreadsheetId =
        typeof req.body?.spreadsheetId === 'string' ? req.body.spreadsheetId.trim() : undefined;

      if (!username || !password) {
        res.status(400).json({ error: 'กรุณากรอก Username และ Password' });
        return;
      }

      const providedGoogleToken = extractGoogleToken(req, true);
      let bridgeEmail = '';
      if (providedGoogleToken) {
        const firebaseIdToken =
          typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : undefined;
        const identity = await verifyGoogleIdentity(firebaseIdToken, providedGoogleToken);
        if (!identity || !isOwnerEmailAllowed(identity.email)) {
          res.status(403).json({ error: 'บัญชี Google นี้ไม่ได้รับอนุญาตให้เข้าถึงไฟล์ร้าน' });
          return;
        }
        bridgeEmail = identity.email;
        setServerGoogleBridgeToken(providedGoogleToken, identity.email);
      }

      const googleToken = await resolveServerSheetAccessToken(providedGoogleToken);
      if (!googleToken) {
        res.status(400).json({
          error:
            'ยังไม่ได้เชื่อมต่อสิทธิ์ Google Sheets บนเซิร์ฟเวอร์ กรุณากดปุ่ม "เชื่อมต่อ Google Sheets ครั้งแรก" หรือตั้งค่า Service Account',
          requiresGoogleBridge: true,
        });
        return;
      }

      const sheetInit = await withSheetLock(`pwdlogin_${requestedSpreadsheetId || 'default'}`, () =>
        ensureSpreadsheetInitialized(
          googleToken,
          bridgeEmail || process.env.OWNER_EMAIL?.trim().toLowerCase() || '',
          requestedSpreadsheetId
        )
      );

      const { data, shopUsers } = await readAllSheetDataRaw(
        googleToken,
        sheetInit.spreadsheetId,
        sheetInit.spreadsheetUrl
      );

      let matchedUser: {
        id: string;
        username: string;
        displayName: string;
        role: ShopUserRole;
      } | null = null;

      const envAdmin = getEnvAdminCredentials();
      if (
        envAdmin &&
        username === envAdmin.username &&
        verifyEnvPasscode(password, envAdmin.passcode)
      ) {
        matchedUser = {
          id: 'env_admin',
          username: envAdmin.username,
          displayName: envAdmin.username,
          role: 'owner',
        };
      } else {
        const found = shopUsers.find((u) => u.username === username);
        if (found && verifyPassword(password, found.passwordHash)) {
          if (!found.active) {
            recordLoginFailure(rateKey);
            res.status(403).json({ error: 'บัญชีผู้ใช้นี้ถูกปิดการใช้งานชั่วคราว กรุณาติดต่อเจ้าของร้าน' });
            return;
          }
          matchedUser = {
            id: found.id,
            username: found.username,
            displayName: found.displayName || found.username,
            role: found.role,
          };
        }
      }

      if (!matchedUser) {
        recordLoginFailure(rateKey);
        if (!envAdmin && shopUsers.length === 0) {
          res.status(401).json({
            error: 'ยังไม่มีบัญชี User / Password ในระบบ กรุณาตั้งค่าบัญชีผู้ดูแลครั้งแรกก่อน',
          });
          return;
        }
        res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        return;
      }

      clearLoginFailures(rateKey);
      const effectiveEmail =
        bridgeEmail ||
        data.settings.ownerEmail ||
        process.env.OWNER_EMAIL?.trim().toLowerCase() ||
        `${matchedUser.username}@shop.local`;

      ownerSpreadsheets.set(effectiveEmail, {
        spreadsheetId: sheetInit.spreadsheetId,
        spreadsheetUrl: sheetInit.spreadsheetUrl,
        customSelected: Boolean(requestedSpreadsheetId),
      });

      const session = createSessionToken(
        effectiveEmail,
        data.settings.sessionTimeoutMinutes,
        providedGoogleToken || undefined,
        {
          username: matchedUser.username,
          displayName: matchedUser.displayName,
          role: matchedUser.role,
          authMethod: 'password',
        }
      );

      await appendAuditLog(googleToken, sheetInit.spreadsheetId, {
        action: 'USER_PASSWORD_LOGIN',
        entityType: 'Auth',
        entityId: matchedUser.id,
        summary: `เข้าสู่ระบบด้วย User/Password: ${matchedUser.username} (${matchedUser.role})`,
        actorEmail: `${matchedUser.username} (${effectiveEmail})`,
        detailsJson: JSON.stringify({ username: matchedUser.username, role: matchedUser.role }),
      });

      res.json({
        sessionToken: session.token,
        expiresAt: session.expiresAt,
        email: effectiveEmail,
        name: matchedUser.displayName,
        picture: '',
        username: matchedUser.username,
        role: matchedUser.role,
        authMethod: 'password',
        spreadsheetId: sheetInit.spreadsheetId,
        createdNewSpreadsheet: sheetInit.createdNew,
      });
    } catch (err: unknown) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'เข้าสู่ระบบไม่สำเร็จ' });
    }
  });

  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    const token = extractSessionToken(req);
    const session = verifySessionToken(token);
    if (session?.authMethod === 'google') {
      clearServerGoogleBridgeToken();
    }
    revokeSessionToken(token);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  const handleVerifySession = (req: Request, res: Response) => {
    const session = verifySessionToken(extractSessionToken(req));
    if (!session) {
      res.status(401).json({ valid: false });
      return;
    }
    res.json({
      valid: true,
      email: session.email,
      username: session.username,
      name: session.displayName,
      role: session.role,
      authMethod: session.authMethod,
      expiresAt: session.expiresAt,
      spreadsheetId:
        ownerSpreadsheets.get(session.email)?.spreadsheetId ||
        parseSpreadsheetId(DEFAULT_SPREADSHEET_ID),
    });
  };
  app.get('/api/auth/verify', handleVerifySession);
  app.post('/api/auth/verify', handleVerifySession);

  // =========================================================================
  // SHOP DATA & CRUD ROUTES (PROTECTED)
  // =========================================================================
  const handleGetShopData = async (req: AuthedRequest, res: Response) => {
    try {
      const { data } = await readAllSheetDataRaw(
        req.googleAccessToken!,
        req.spreadsheetId!,
        req.spreadsheetUrl!
      );
      res.json(data);
    } catch (err: unknown) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'โหลดข้อมูลจาก Google Sheets ไม่สำเร็จ' });
    }
  };
  app.get('/api/shop/data', requireOwnerSession, handleGetShopData);
  app.post('/api/shop/data', requireOwnerSession, handleGetShopData);

  app.post('/api/shop/connect-spreadsheet', requireOwnerSession, requireOwnerRole, async (req: AuthedRequest, res: Response) => {
    try {
      const targetIdInput =
        typeof req.body?.spreadsheetId === 'string' ? req.body.spreadsheetId.trim() : '';
      if (!targetIdInput) {
        res.status(400).json({ error: 'กรุณาระบุ Spreadsheet ID หรือลิงก์ Google Sheets' });
        return;
      }

      const token = req.googleAccessToken!;
      const email = req.ownerEmail!;

      const init = await withSheetLock(`connect_${email}`, async () => {
        return ensureSpreadsheetInitialized(token, email, targetIdInput);
      });

      ownerSpreadsheets.set(email, {
        spreadsheetId: init.spreadsheetId,
        spreadsheetUrl: init.spreadsheetUrl,
        customSelected: true,
      });

      await appendAuditLog(token, init.spreadsheetId, {
        action: 'CONNECT_SPREADSHEET',
        entityType: 'System',
        entityId: init.spreadsheetId,
        summary: `เชื่อมต่อ Google Spreadsheet ID: ${init.spreadsheetId}`,
        actorEmail: email,
        detailsJson: JSON.stringify({ spreadsheetId: init.spreadsheetId }),
      });

      res.json({
        spreadsheetId: init.spreadsheetId,
        spreadsheetUrl: init.spreadsheetUrl,
      });
    } catch (err: unknown) {
      const e = err as Error & { status?: number };
      res.status(e.status || 400).json({
        error: e.message || 'ไม่สามารถเชื่อมต่อ Spreadsheet ID ที่ระบุได้ กรุณาตรวจสอบสิทธิ์หรือรหัส ID',
      });
    }
  });

  // --- PRODUCTS ---
  app.post('/api/shop/products', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const name = String(req.body?.name || '').trim();
      const code = String(req.body?.code || '').trim();
      const unitKg = Number(req.body?.unitKg ?? 10);
      const active = req.body?.active !== false;
      if (!name) {
        res.status(400).json({ error: 'กรุณาระบุชื่อสินค้า' });
        return;
      }
      if (!Number.isFinite(unitKg) || unitKg <= 0) {
        res.status(400).json({ error: 'น้ำหนักต่อหน่วยต้องมากกว่า 0' });
        return;
      }

      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const item = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const now = new Date().toISOString();
        const product: Product = {
          id: makeId('prod'),
          code: code || `P${String(data.products.length + 1).padStart(3, '0')}`,
          name,
          unitKg: round3(unitKg),
          active,
          createdAt: now,
          updatedAt: now,
        };
        await appendRows(token, spreadsheetId, 'Products', [
          rowFromRecord('Products', { ...product }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Products',
          entityId: product.id,
          summary: `เพิ่มสินค้า ${product.name} (${product.unitKg} กก./หน่วย)`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(product),
        });
        return product;
      });
      res.json(item);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/products/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.products.find((p) => p.id === id);
        if (!existing) return null;
        const unitKg = Number(req.body?.unitKg ?? existing.unitKg);
        const name = String(req.body?.name ?? existing.name).trim();
        if (!name || !Number.isFinite(unitKg) || unitKg <= 0) {
          throw new Error('ข้อมูลสินค้าไม่ถูกต้อง');
        }
        const record: Product = {
          ...existing,
          code: String(req.body?.code ?? existing.code).trim(),
          name,
          unitKg: round3(unitKg),
          active: req.body?.active !== undefined ? Boolean(req.body.active) : existing.active,
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Products', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Products',
          entityId: id,
          summary: `แก้ไขสินค้า ${record.name}`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบข้อมูลสินค้า' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/products/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const used =
          data.purchases.some((p) => p.productId === id) ||
          data.loads.some((l) => l.productId === id) ||
          data.bills.some((b) => b.productId === id) ||
          data.claims.some((c) => c.productId === id);
        if (used) {
          return {
            error: 'ไม่สามารถลบสินค้าที่มีประวัติธุรกรรมแล้วได้ กรุณาปิดใช้งานสินค้าแทน',
            status: 409 as const,
          };
        }
        const sheetId = sheetMetaMap.get('Products');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Products');
        const deleted = await deleteRowById(token, spreadsheetId, 'Products', sheetId, id);
        if (!deleted) return { error: 'ไม่พบสินค้า', status: 404 as const };
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Products',
          entityId: id,
          summary: `ลบสินค้า ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return { status: 200 as const };
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- SUPPLIERS ---
  app.post('/api/shop/suppliers', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'กรุณาระบุชื่อผู้ขาย (Supplier)' });
        return;
      }
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const item = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const now = new Date().toISOString();
        const sup: Supplier = {
          id: makeId('sup'),
          code:
            String(req.body?.code || '').trim() ||
            `S${String(data.suppliers.length + 1).padStart(3, '0')}`,
          name,
          phone: String(req.body?.phone || '').trim(),
          note: String(req.body?.note || '').trim(),
          createdAt: now,
          updatedAt: now,
        };
        await appendRows(token, spreadsheetId, 'Suppliers', [
          rowFromRecord('Suppliers', { ...sup }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Suppliers',
          entityId: sup.id,
          summary: `เพิ่มผู้ขาย ${sup.name}`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(sup),
        });
        return sup;
      });
      res.json(item);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/suppliers/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.suppliers.find((s) => s.id === id);
        if (!existing) return null;
        const name = String(req.body?.name ?? existing.name).trim();
        if (!name) throw new Error('กรุณาระบุชื่อผู้ขาย');
        const record: Supplier = {
          ...existing,
          code: String(req.body?.code ?? existing.code).trim(),
          name,
          phone: String(req.body?.phone ?? existing.phone).trim(),
          note: String(req.body?.note ?? existing.note).trim(),
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Suppliers', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Suppliers',
          entityId: id,
          summary: `แก้ไขผู้ขาย ${record.name}`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบข้อมูลผู้ขาย' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/suppliers/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const used =
          data.purchases.some((p) => p.supplierId === id) ||
          data.claims.some((c) => c.supplierId === id);
        if (used) {
          return { error: 'ไม่สามารถลบผู้ขายที่มีประวัติการซื้อหรือเคลมได้', status: 409 as const };
        }
        const sheetId = sheetMetaMap.get('Suppliers');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Suppliers');
        const deleted = await deleteRowById(token, spreadsheetId, 'Suppliers', sheetId, id);
        if (!deleted) return { error: 'ไม่พบผู้ขาย', status: 404 as const };
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Suppliers',
          entityId: id,
          summary: `ลบผู้ขาย ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return { status: 200 as const };
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- CUSTOMERS ---
  app.post('/api/shop/customers', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'กรุณาระบุชื่อลูกค้า' });
        return;
      }
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const item = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const now = new Date().toISOString();
        const cust: Customer = {
          id: makeId('cust'),
          code:
            String(req.body?.code || '').trim() ||
            `C${String(data.customers.length + 1).padStart(3, '0')}`,
          name,
          phone: String(req.body?.phone || '').trim(),
          note: String(req.body?.note || '').trim(),
          createdAt: now,
          updatedAt: now,
        };
        await appendRows(token, spreadsheetId, 'Customers', [
          rowFromRecord('Customers', { ...cust }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Customers',
          entityId: cust.id,
          summary: `เพิ่มลูกค้า ${cust.name}`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(cust),
        });
        return cust;
      });
      res.json(item);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/customers/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.customers.find((c) => c.id === id);
        if (!existing) return null;
        const name = String(req.body?.name ?? existing.name).trim();
        if (!name) throw new Error('กรุณาระบุชื่อลูกค้า');
        const record: Customer = {
          ...existing,
          code: String(req.body?.code ?? existing.code).trim(),
          name,
          phone: String(req.body?.phone ?? existing.phone).trim(),
          note: String(req.body?.note ?? existing.note).trim(),
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Customers', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Customers',
          entityId: id,
          summary: `แก้ไขลูกค้า ${record.name}`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบข้อมูลลูกค้า' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/customers/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const used =
          data.loads.some((l) => l.customerId === id) ||
          data.bills.some((b) => b.customerId === id) ||
          data.collections.some((c) => c.customerId === id);
        if (used) {
          return { error: 'ไม่สามารถลบลูกค้าที่มีประวัติธุรกรรมได้', status: 409 as const };
        }
        const sheetId = sheetMetaMap.get('Customers');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Customers');
        const deleted = await deleteRowById(token, spreadsheetId, 'Customers', sheetId, id);
        if (!deleted) return { error: 'ไม่พบลูกค้า', status: 404 as const };
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Customers',
          entityId: id,
          summary: `ลบลูกค้า ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return { status: 200 as const };
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- PURCHASES ---
  app.post('/api/shop/purchases', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const date = normalizeDateISO(req.body?.date);
      const productId = String(req.body?.productId || '').trim();
      const supplierId = String(req.body?.supplierId || '').trim();
      const qty = Number(req.body?.qty);
      const unitKg = Number(req.body?.unitKg);
      const pricePerKg = Number(req.body?.pricePerKg);
      const note = String(req.body?.note || '').trim();

      if (!productId || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitKg) || unitKg <= 0) {
        res.status(400).json({ error: 'กรุณาระบุสินค้า จำนวน และน้ำหนักต่อหน่วยให้ถูกต้อง' });
        return;
      }
      if (!Number.isFinite(pricePerKg) || pricePerKg < 0) {
        res.status(400).json({ error: 'ราคาทุนต่อกิโลกรัมไม่ถูกต้อง' });
        return;
      }

      const totalKg = round3(qty * unitKg);
      const totalAmount = round2(totalKg * pricePerKg);

      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const item = await withSheetLock(spreadsheetId, async () => {
        const now = new Date().toISOString();
        const record: Purchase = {
          id: makeId('pur'),
          date,
          productId,
          supplierId,
          qty: round3(qty),
          unitKg: round3(unitKg),
          totalKg,
          pricePerKg: round2(pricePerKg),
          totalAmount,
          note,
          createdAt: now,
          updatedAt: now,
        };
        await appendRows(token, spreadsheetId, 'Purchases', [
          rowFromRecord('Purchases', { ...record }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Purchases',
          entityId: record.id,
          summary: `บันทึกซื้อสินค้า ${totalKg} กก. (${totalAmount} บาท)`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      res.json(item);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/purchases/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.purchases.find((p) => p.id === id);
        if (!existing) return null;

        const qtyChanged = req.body?.qty !== undefined || req.body?.unitKg !== undefined;
        const priceChanged = req.body?.pricePerKg !== undefined;
        const qty = Number(req.body?.qty ?? existing.qty);
        const unitKg = Number(req.body?.unitKg ?? existing.unitKg);
        const pricePerKg = Number(req.body?.pricePerKg ?? existing.pricePerKg);
        if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitKg) || unitKg <= 0) {
          throw new Error('จำนวนและน้ำหนักต่อหน่วยต้องมากกว่า 0');
        }
        const totalKg = qtyChanged ? round3(qty * unitKg) : existing.totalKg;
        const totalAmount =
          qtyChanged || priceChanged ? round2(totalKg * pricePerKg) : existing.totalAmount;

        const record: Purchase = {
          ...existing,
          date: normalizeDateISO(req.body?.date ?? existing.date),
          productId: String(req.body?.productId ?? existing.productId),
          supplierId: String(req.body?.supplierId ?? existing.supplierId),
          qty: round3(qty),
          unitKg: round3(unitKg),
          totalKg,
          pricePerKg: round2(pricePerKg),
          totalAmount,
          note: String(req.body?.note ?? existing.note).trim(),
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Purchases', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Purchases',
          entityId: id,
          summary: `แก้ไขรายการซื้อ ${id} (${totalKg} กก.)`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบรายการซื้อ' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/purchases/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const ok = await withSheetLock(spreadsheetId, async () => {
        const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const sheetId = sheetMetaMap.get('Purchases');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Purchases');
        const deleted = await deleteRowById(token, spreadsheetId, 'Purchases', sheetId, id);
        if (!deleted) return false;
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Purchases',
          entityId: id,
          summary: `ลบรายการซื้อ ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return true;
      });
      if (!ok) {
        res.status(404).json({ error: 'ไม่พบรายการซื้อ' });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- LOADS (ขึ้นรถ ตัดสต็อก) ---
  app.post('/api/shop/loads', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const date = normalizeDateISO(req.body?.date);
      const loadType = String(req.body?.loadType || 'ส่งลูกค้า').trim();
      const productId = String(req.body?.productId || '').trim();
      const customerId = String(req.body?.customerId || '').trim();
      const totalKg = Number(req.body?.totalKg);
      const vehicle = String(req.body?.vehicle || '').trim();
      const note = String(req.body?.note || '').trim();

      if (!productId || !Number.isFinite(totalKg) || totalKg <= 0) {
        res.status(400).json({ error: 'กรุณาระบุสินค้าและน้ำหนักขึ้นรถที่มากกว่า 0' });
        return;
      }

      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const available = getAvailableStockForProduct(
          productId,
          data.purchases,
          data.loads,
          data.claims
        );
        if (totalKg > available + 0.005) {
          return {
            error: `สต็อกคงเหลือไม่เพียงพอ (คงเหลือ ${available} กก. แต่ต้องการขึ้นรถ ${totalKg} กก.)`,
            status: 400 as const,
          };
        }

        const now = new Date().toISOString();
        const record: Load = {
          id: makeId('load'),
          date,
          loadType,
          productId,
          customerId,
          totalKg: round3(totalKg),
          vehicle,
          note,
          createdAt: now,
          updatedAt: now,
        };
        await appendRows(token, spreadsheetId, 'Loads', [
          rowFromRecord('Loads', { ...record }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Loads',
          entityId: record.id,
          summary: `ขึ้นรถ (${loadType}) ${record.totalKg} กก.`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return { status: 200 as const, record };
      });

      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result.record);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/loads/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.loads.find((l) => l.id === id);
        if (!existing) return { error: 'ไม่พบรายการขึ้นรถ', status: 404 as const };

        const productId = String(req.body?.productId ?? existing.productId);
        const totalKg = Number(req.body?.totalKg ?? existing.totalKg);
        if (!Number.isFinite(totalKg) || totalKg <= 0) {
          return { error: 'น้ำหนักขึ้นรถต้องมากกว่า 0', status: 400 as const };
        }

        const available = getAvailableStockForProduct(
          productId,
          data.purchases,
          data.loads,
          data.claims,
          id
        );
        if (totalKg > available + 0.005) {
          return {
            error: `สต็อกคงเหลือไม่เพียงพอ (คงเหลือ ${available} กก.)`,
            status: 400 as const,
          };
        }

        const record: Load = {
          ...existing,
          date: normalizeDateISO(req.body?.date ?? existing.date),
          loadType: String(req.body?.loadType ?? existing.loadType).trim(),
          productId,
          customerId: String(req.body?.customerId ?? existing.customerId).trim(),
          totalKg: round3(totalKg),
          vehicle: String(req.body?.vehicle ?? existing.vehicle).trim(),
          note: String(req.body?.note ?? existing.note).trim(),
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Loads', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Loads',
          entityId: id,
          summary: `แก้ไขรายการขึ้นรถ ${id} (${record.totalKg} กก.)`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return { status: 200 as const, record };
      });

      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result.record);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/loads/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const hasBills = data.bills.some((b) => b.loadId === id);
        if (hasBills) {
          return {
            error: 'ไม่สามารถลบรายการขึ้นรถที่มีการตัดบิลแล้ว กรุณาลบบิลที่เกี่ยวข้องก่อน',
            status: 409 as const,
          };
        }
        const sheetId = sheetMetaMap.get('Loads');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Loads');
        const deleted = await deleteRowById(token, spreadsheetId, 'Loads', sheetId, id);
        if (!deleted) return { error: 'ไม่พบรายการขึ้นรถ', status: 404 as const };
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Loads',
          entityId: id,
          summary: `ลบรายการขึ้นรถ ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return { status: 200 as const };
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- BILLS (ตัดบิล) ---
  app.post('/api/shop/bills', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const billNo = String(req.body?.billNo || '').trim();
      const date = normalizeDateISO(req.body?.date);
      const loadId = String(req.body?.loadId || '').trim();
      const productId = String(req.body?.productId || '').trim();
      const customerId = String(req.body?.customerId || '').trim();
      const weightKgRaw = req.body?.weightKg === '' || req.body?.weightKg == null ? 0 : Number(req.body?.weightKg);
      const pricePerKgRaw = req.body?.pricePerKg === '' || req.body?.pricePerKg == null ? 0 : Number(req.body?.pricePerKg);
      const explicitTotalRaw = req.body?.totalAmount === '' || req.body?.totalAmount == null ? NaN : Number(req.body?.totalAmount);
      const isLegacy = Boolean(req.body?.legacy) || !loadId;
      const note = String(req.body?.note || '').trim();
      const confirmOverLoad = Boolean(req.body?.confirmOverLoad);

      if (isLegacy && !loadId) {
        const finalTotal = Number.isFinite(explicitTotalRaw)
          ? round2(explicitTotalRaw)
          : round2(weightKgRaw * pricePerKgRaw);
        if (!billNo || !Number.isFinite(weightKgRaw) || weightKgRaw < 0 || !Number.isFinite(finalTotal) || finalTotal <= 0) {
          res.status(400).json({ error: 'กรุณาระบุเลขที่บิลและยอดบิลค้าง (มากกว่า 0) ให้ถูกต้อง' });
          return;
        }
      } else {
        if (!billNo || !productId || !Number.isFinite(weightKgRaw) || weightKgRaw <= 0) {
          res.status(400).json({ error: 'กรุณาระบุเลขที่บิล สินค้า และน้ำหนักให้ถูกต้อง' });
          return;
        }
        if (!Number.isFinite(pricePerKgRaw) || pricePerKgRaw < 0) {
          res.status(400).json({ error: 'ราคาขายต่อกิโลกรัมไม่ถูกต้อง' });
          return;
        }
      }

      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        if (loadId) {
          const load = data.loads.find((l) => l.id === loadId);
          if (!load) {
            return { error: 'ไม่พบรายการขึ้นรถที่อ้างอิง', status: 404 as const };
          }
          const billedSoFar = data.bills
            .filter((b) => b.loadId === loadId)
            .reduce((s, b) => s + Number(b.weightKg || 0), 0);
          const remaining = round3(load.totalKg - billedSoFar);
          if (weightKgRaw > remaining + 0.005 && !confirmOverLoad) {
            return {
              error: `น้ำหนักตัดบิล (${weightKgRaw} กก.) เกินน้ำหนักขึ้นรถคงเหลือ (${remaining} กก.)`,
              status: 409 as const,
              requiresConfirmation: true,
            };
          }
        }

        const totalAmount =
          isLegacy && !loadId
            ? Number.isFinite(explicitTotalRaw)
              ? round2(explicitTotalRaw)
              : round2(weightKgRaw * pricePerKgRaw)
            : round2(weightKgRaw * pricePerKgRaw);

        const now = new Date().toISOString();
        const record: Bill = {
          id: makeId('bill'),
          billNo,
          date,
          loadId,
          productId,
          customerId,
          weightKg: round3(weightKgRaw),
          pricePerKg: round2(isLegacy && !loadId ? 0 : pricePerKgRaw),
          totalAmount,
          note,
          legacy: isLegacy,
          createdAt: now,
          updatedAt: now,
        };

        await appendRows(token, spreadsheetId, 'Bills', [
          rowFromRecord('Bills', { ...record }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Bills',
          entityId: record.id,
          summary: `${record.legacy ? 'คีย์บิลค้างเก่า' : 'ตัดบิล'}เลขที่ ${record.billNo} (${record.totalAmount} บาท)`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return { status: 200 as const, record };
      });

      if ('error' in result) {
        res.status(result.status).json(result);
        return;
      }
      res.json(result.record);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/bills/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.bills.find((b) => b.id === id);
        if (!existing) return { error: 'ไม่พบบิล', status: 404 as const };

        const loadId = String(req.body?.loadId ?? existing.loadId).trim();
        const isLegacy = Boolean(req.body?.legacy ?? existing.legacy) || !loadId;
        const billNo = String(req.body?.billNo ?? existing.billNo).trim();
        const weightKg = Number(req.body?.weightKg ?? existing.weightKg);
        const pricePerKg = Number(req.body?.pricePerKg ?? existing.pricePerKg);
        const explicitTotal =
          req.body?.totalAmount === '' || req.body?.totalAmount == null
            ? NaN
            : Number(req.body?.totalAmount);

        let totalAmount = round2(weightKg * pricePerKg);
        if (isLegacy && !loadId) {
          totalAmount = Number.isFinite(explicitTotal) ? round2(explicitTotal) : existing.totalAmount;
          if (!billNo || !Number.isFinite(weightKg) || weightKg < 0 || !Number.isFinite(totalAmount) || totalAmount <= 0) {
            return { error: 'กรุณาระบุเลขที่บิลและยอดบิลค้างให้ถูกต้อง', status: 400 as const };
          }
        } else {
          if (!billNo || !Number.isFinite(weightKg) || weightKg <= 0 || !Number.isFinite(pricePerKg) || pricePerKg < 0) {
            return { error: 'น้ำหนักและราคาขายไม่ถูกต้อง', status: 400 as const };
          }
          totalAmount = round2(weightKg * pricePerKg);
        }

        const record: Bill = {
          ...existing,
          billNo,
          date: normalizeDateISO(req.body?.date ?? existing.date),
          loadId,
          productId: String(req.body?.productId ?? existing.productId).trim(),
          customerId: String(req.body?.customerId ?? existing.customerId).trim(),
          weightKg: round3(weightKg),
          pricePerKg: round2(isLegacy && !loadId ? 0 : pricePerKg),
          totalAmount,
          note: String(req.body?.note ?? existing.note).trim(),
          legacy: isLegacy,
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Bills', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Bills',
          entityId: id,
          summary: `แก้ไขบิลเลขที่ ${record.billNo}`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return { status: 200 as const, record };
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result.record);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/bills/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const hasCols = data.collections.some((c) => c.billId === id);
        if (hasCols) {
          return {
            error: 'ไม่สามารถลบบิลที่มีประวัติการเก็บเงินเชื่อมอยู่ได้ กรุณาลบรายการเก็บเงินที่เกี่ยวข้องก่อน',
            status: 409 as const,
          };
        }
        const sheetId = sheetMetaMap.get('Bills');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Bills');
        const deleted = await deleteRowById(token, spreadsheetId, 'Bills', sheetId, id);
        if (!deleted) return { error: 'ไม่พบบิล', status: 404 as const };
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Bills',
          entityId: id,
          summary: `ลบบิล ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return { status: 200 as const };
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- COLLECTIONS (เก็บเงิน + FIFO กลุ่มบิล) ---
  app.post('/api/shop/collections', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const date = normalizeDateISO(req.body?.date);
      const billId = String(req.body?.billId || '').trim();
      const billNo = String(req.body?.billNo || '').trim();
      const billDate = req.body?.billDate ? normalizeDateISO(req.body.billDate) : '';
      const customerId = String(req.body?.customerId || '').trim();
      const productId = String(req.body?.productId || '').trim();
      const amount = Number(req.body?.amount);
      const method = (['สด', 'โอน', 'เช็ค'].includes(req.body?.method)
        ? req.body.method
        : 'สด') as CollectionMethod;
      const status = (req.body?.status === 'ค้างเก็บ' ? 'ค้างเก็บ' : 'เก็บแล้ว') as CollectionStatus;
      const note = String(req.body?.note || '').trim();
      const useFifoGroup = Boolean(req.body?.useFifoGroup);
      const confirmOverpay = Boolean(req.body?.confirmOverpay);

      if (!Number.isFinite(amount) || amount <= 0) {
        res.status(400).json({ error: 'จำนวนเงินต้องมากกว่า 0' });
        return;
      }

      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const billsWithCol = computeBillsWithCollections(data.bills, data.collections);
        const now = new Date().toISOString();
        const createdRecords: Collection[] = [];

        if (useFifoGroup && billNo && billDate) {
          // Distribute across all matching bills in the same (billNo + billDate) group in FIFO order
          const groupBills = billsWithCol
            .filter((b) => b.billNo === billNo && b.date === billDate)
            .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));

          if (groupBills.length === 0) {
            return { error: 'ไม่พบรายการบิลในกลุ่มที่ระบุ', status: 404 as const };
          }

          const totalOutstanding = round2(
            groupBills.reduce((s, b) => s + Math.max(0, b.outstandingAmount), 0)
          );
          if (status === 'เก็บแล้ว' && amount > totalOutstanding + 0.01 && !confirmOverpay) {
            return {
              error: `ยอดเก็บเงิน (${amount} บาท) สูงกว่ายอดค้างของกลุ่มบิล (${totalOutstanding} บาท)`,
              status: 409 as const,
              requiresConfirmation: true,
            };
          }

          let remaining = round2(amount);
          for (let i = 0; i < groupBills.length && remaining > 0.005; i++) {
            const b = groupBills[i];
            const room = Math.max(0, b.outstandingAmount);
            const isLast = i === groupBills.length - 1;
            const alloc = isLast ? remaining : Math.min(remaining, room);
            if (alloc <= 0.005) continue;

            const rec: Collection = {
              id: makeId('col'),
              date,
              billId: b.id,
              billNo: b.billNo,
              billDate: b.date,
              customerId: b.customerId || customerId,
              productId: b.productId || productId,
              amount: round2(alloc),
              method,
              status,
              note: note ? `${note} (FIFO กลุ่มบิล ${billNo})` : `FIFO กลุ่มบิล ${billNo}`,
              createdAt: now,
              updatedAt: now,
            };
            createdRecords.push(rec);
            remaining = round2(remaining - alloc);
          }

          // Edge case if all bills already had 0 outstanding and confirmOverpay was passed
          if (createdRecords.length === 0 && groupBills.length > 0) {
            const first = groupBills[0];
            createdRecords.push({
              id: makeId('col'),
              date,
              billId: first.id,
              billNo: first.billNo,
              billDate: first.date,
              customerId: first.customerId || customerId,
              productId: first.productId || productId,
              amount: round2(amount),
              method,
              status,
              note,
              createdAt: now,
              updatedAt: now,
            });
          }
        } else {
          // Single bill line payment
          if (billId) {
            const targetBill = billsWithCol.find((b) => b.id === billId);
            if (!targetBill) {
              return { error: 'ไม่พบรายการบิลที่เลือก', status: 404 as const };
            }
            if (
              status === 'เก็บแล้ว' &&
              amount > Math.max(0, targetBill.outstandingAmount) + 0.01 &&
              !confirmOverpay
            ) {
              return {
                error: `ยอดเก็บเงิน (${amount} บาท) สูงกว่ายอดค้างของบิล (${Math.max(0, targetBill.outstandingAmount)} บาท)`,
                status: 409 as const,
                requiresConfirmation: true,
              };
            }
          }

          createdRecords.push({
            id: makeId('col'),
            date,
            billId,
            billNo,
            billDate,
            customerId,
            productId,
            amount: round2(amount),
            method,
            status,
            note,
            createdAt: now,
            updatedAt: now,
          });
        }

        await appendRows(
          token,
          spreadsheetId,
          'Collections',
          createdRecords.map((r) => rowFromRecord('Collections', { ...r }, spreadsheetId))
        );
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Collections',
          entityId: createdRecords.map((r) => r.id).join(','),
          summary: `บันทึกเก็บเงินบิล ${billNo || billId} จำนวน ${round2(amount)} บาท (${status}/${method})`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(createdRecords),
        });
        return { status: 200 as const, records: createdRecords };
      });

      if ('error' in result) {
        res.status(result.status).json(result);
        return;
      }
      res.json(result.records);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/collections/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.collections.find((c) => c.id === id);
        if (!existing) return null;

        const amount = Number(req.body?.amount ?? existing.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
          throw new Error('จำนวนเงินต้องมากกว่า 0');
        }

        const record: Collection = {
          ...existing,
          date: normalizeDateISO(req.body?.date ?? existing.date),
          billId: String(req.body?.billId ?? existing.billId),
          billNo: String(req.body?.billNo ?? existing.billNo),
          billDate: req.body?.billDate ? normalizeDateISO(req.body.billDate) : existing.billDate,
          customerId: String(req.body?.customerId ?? existing.customerId),
          productId: String(req.body?.productId ?? existing.productId),
          amount: round2(amount),
          method: (['สด', 'โอน', 'เช็ค'].includes(req.body?.method)
            ? req.body.method
            : existing.method) as CollectionMethod,
          status: (req.body?.status === 'ค้างเก็บ'
            ? 'ค้างเก็บ'
            : req.body?.status === 'เก็บแล้ว'
              ? 'เก็บแล้ว'
              : existing.status) as CollectionStatus,
          note: String(req.body?.note ?? existing.note).trim(),
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Collections', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Collections',
          entityId: id,
          summary: `แก้ไขการเก็บเงิน ${id} (${record.amount} บาท - ${record.status})`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบรายการเก็บเงิน' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/collections/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const ok = await withSheetLock(spreadsheetId, async () => {
        const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const sheetId = sheetMetaMap.get('Collections');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Collections');
        const deleted = await deleteRowById(token, spreadsheetId, 'Collections', sheetId, id);
        if (!deleted) return false;
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Collections',
          entityId: id,
          summary: `ลบรายการเก็บเงิน ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return true;
      });
      if (!ok) {
        res.status(404).json({ error: 'ไม่พบรายการเก็บเงิน' });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- CLAIMS (เคลมของเสีย) ---
  app.post('/api/shop/claims', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const date = normalizeDateISO(req.body?.date);
      const productId = String(req.body?.productId || '').trim();
      const supplierId = String(req.body?.supplierId || '').trim();
      const weightKg = Number(req.body?.weightKg);
      const reason = String(req.body?.reason || 'ช้ำ/เสียหาย').trim();
      const claimAmount = Number(req.body?.claimAmount ?? 0);
      const status = (['รอดำเนินการ', 'ชดเชยแล้ว', 'ไม่อนุมัติ'].includes(req.body?.status)
        ? req.body.status
        : 'รอดำเนินการ') as ClaimStatus;
      const deductStock = Boolean(req.body?.deductStock);
      const note = String(req.body?.note || '').trim();

      if (!productId || !Number.isFinite(weightKg) || weightKg <= 0) {
        res.status(400).json({ error: 'กรุณาระบุสินค้าและน้ำหนักเคลมที่มากกว่า 0' });
        return;
      }

      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        if (deductStock) {
          const available = getAvailableStockForProduct(
            productId,
            data.purchases,
            data.loads,
            data.claims
          );
          if (weightKg > available + 0.005) {
            return {
              error: `สต็อกคงเหลือไม่เพียงพอสำหรับการตัดสต็อกเคลม (คงเหลือ ${available} กก.)`,
              status: 400 as const,
            };
          }
        }
        const now = new Date().toISOString();
        const record: Claim = {
          id: makeId('claim'),
          date,
          productId,
          supplierId,
          weightKg: round3(weightKg),
          reason,
          claimAmount: round2(Number.isFinite(claimAmount) ? claimAmount : 0),
          status,
          deductStock,
          note,
          createdAt: now,
          updatedAt: now,
        };
        await appendRows(token, spreadsheetId, 'Claims', [
          rowFromRecord('Claims', { ...record }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Claims',
          entityId: record.id,
          summary: `บันทึกเคลม ${record.weightKg} กก. (${deductStock ? 'ตัดสต็อก' : 'ไม่ตัดสต็อก'})`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return { status: 200 as const, record };
      });

      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result.record);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/claims/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.claims.find((c) => c.id === id);
        if (!existing) return null;

        const weightKg = Number(req.body?.weightKg ?? existing.weightKg);
        if (!Number.isFinite(weightKg) || weightKg <= 0) {
          throw new Error('น้ำหนักเคลมต้องมากกว่า 0');
        }
        const record: Claim = {
          ...existing,
          date: normalizeDateISO(req.body?.date ?? existing.date),
          productId: String(req.body?.productId ?? existing.productId),
          supplierId: String(req.body?.supplierId ?? existing.supplierId),
          weightKg: round3(weightKg),
          reason: String(req.body?.reason ?? existing.reason).trim(),
          claimAmount: round2(Number(req.body?.claimAmount ?? existing.claimAmount)),
          status: (['รอดำเนินการ', 'ชดเชยแล้ว', 'ไม่อนุมัติ'].includes(req.body?.status)
            ? req.body.status
            : existing.status) as ClaimStatus,
          deductStock:
            req.body?.deductStock !== undefined
              ? Boolean(req.body.deductStock)
              : existing.deductStock,
          note: String(req.body?.note ?? existing.note).trim(),
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Claims', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Claims',
          entityId: id,
          summary: `แก้ไขเคลม ${id} (${record.status})`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบรายการเคลม' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/claims/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const ok = await withSheetLock(spreadsheetId, async () => {
        const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const sheetId = sheetMetaMap.get('Claims');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Claims');
        const deleted = await deleteRowById(token, spreadsheetId, 'Claims', sheetId, id);
        if (!deleted) return false;
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Claims',
          entityId: id,
          summary: `ลบรายการเคลม ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return true;
      });
      if (!ok) {
        res.status(404).json({ error: 'ไม่พบรายการเคลม' });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- EXPENSES (ค่าใช้จ่ายอื่น ๆ) ---
  app.post('/api/shop/expenses', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const date = normalizeDateISO(req.body?.date);
      const category = String(req.body?.category || 'อื่นๆ').trim();
      const amount = Number(req.body?.amount);
      const description = String(req.body?.description || '').trim();
      const note = String(req.body?.note || '').trim();

      if (!Number.isFinite(amount) || amount <= 0) {
        res.status(400).json({ error: 'จำนวนเงินค่าใช้จ่ายต้องมากกว่า 0' });
        return;
      }

      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const item = await withSheetLock(spreadsheetId, async () => {
        const now = new Date().toISOString();
        const record: Expense = {
          id: makeId('exp'),
          date,
          category,
          amount: round2(amount),
          description,
          note,
          createdAt: now,
          updatedAt: now,
        };
        await appendRows(token, spreadsheetId, 'Expenses', [
          rowFromRecord('Expenses', { ...record }, spreadsheetId),
        ]);
        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE',
          entityType: 'Expenses',
          entityId: record.id,
          summary: `บันทึกค่าใช้จ่าย ${category} ${record.amount} บาท`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      res.json(item);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/shop/expenses/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async () => {
        const { data } = await readAllSheetDataRaw(token, spreadsheetId);
        const existing = data.expenses.find((e) => e.id === id);
        if (!existing) return null;

        const amount = Number(req.body?.amount ?? existing.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
          throw new Error('จำนวนเงินค่าใช้จ่ายต้องมากกว่า 0');
        }
        const record: Expense = {
          ...existing,
          date: normalizeDateISO(req.body?.date ?? existing.date),
          category: String(req.body?.category ?? existing.category).trim(),
          amount: round2(amount),
          description: String(req.body?.description ?? existing.description).trim(),
          note: String(req.body?.note ?? existing.note).trim(),
          updatedAt: new Date().toISOString(),
        };
        await updateRowById(token, spreadsheetId, 'Expenses', id, { ...record });
        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE',
          entityType: 'Expenses',
          entityId: id,
          summary: `แก้ไขค่าใช้จ่าย ${id} (${record.amount} บาท)`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(record),
        });
        return record;
      });
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบรายการค่าใช้จ่าย' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/shop/expenses/:id', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const ok = await withSheetLock(spreadsheetId, async () => {
        const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
        const sheetId = sheetMetaMap.get('Expenses');
        if (sheetId === undefined) throw new Error('ไม่พบแท็บ Expenses');
        const deleted = await deleteRowById(token, spreadsheetId, 'Expenses', sheetId, id);
        if (!deleted) return false;
        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE',
          entityType: 'Expenses',
          entityId: id,
          summary: `ลบรายการค่าใช้จ่าย ${id}`,
          actorEmail: req.ownerEmail!,
          detailsJson: '{}',
        });
        return true;
      });
      if (!ok) {
        res.status(404).json({ error: 'ไม่พบรายการค่าใช้จ่าย' });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- SETTINGS ---
  app.put('/api/shop/settings', requireOwnerSession, async (req: AuthedRequest, res: Response) => {
    try {
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;
      const updates = req.body || {};

      await withSheetLock(spreadsheetId, async () => {
        if (Array.isArray(updates.expenseCategories)) {
          await upsertSettingValue(
            token,
            spreadsheetId,
            'expenseCategories',
            JSON.stringify(updates.expenseCategories.map(String))
          );
        }
        if (Array.isArray(updates.loadTypes)) {
          await upsertSettingValue(
            token,
            spreadsheetId,
            'loadTypes',
            JSON.stringify(updates.loadTypes.map(String))
          );
        }
        if (Array.isArray(updates.claimReasons)) {
          await upsertSettingValue(
            token,
            spreadsheetId,
            'claimReasons',
            JSON.stringify(updates.claimReasons.map(String))
          );
        }
        if (updates.sessionTimeoutMinutes !== undefined) {
          const mins = Math.max(15, Math.min(1440, Number(updates.sessionTimeoutMinutes) || 480));
          await upsertSettingValue(token, spreadsheetId, 'sessionTimeoutMinutes', String(mins));
        }
        if (
          updates.costMethod === 'UNSPECIFIED' ||
          updates.costMethod === 'WEIGHTED_AVG' ||
          updates.costMethod === 'CASH_FLOW'
        ) {
          await upsertSettingValue(token, spreadsheetId, 'costMethod', updates.costMethod);
        }
        if (typeof updates.lastBackupDate === 'string') {
          await upsertSettingValue(token, spreadsheetId, 'lastBackupDate', updates.lastBackupDate);
        }

        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE_SETTINGS',
          entityType: 'Settings',
          entityId: 'settings',
          summary: 'อัปเดตการตั้งค่าระบบ',
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(updates),
        });
      });

      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- SHOP USERS (USER / PASSWORD ACCOUNTS IN GOOGLE SHEETS) ---
  app.post('/api/shop/users', requireOwnerSession, requireOwnerRole, async (req: AuthedRequest, res: Response) => {
    try {
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;
      const username = normalizeUsername(req.body?.username);
      const displayName = String(req.body?.displayName || '').trim() || username;
      const password = String(req.body?.password || '');
      const role: ShopUserRole = req.body?.role === 'owner' ? 'owner' : 'staff';

      const uErr = validateUsername(username);
      if (uErr) {
        res.status(400).json({ error: uErr });
        return;
      }
      const pErr = validatePassword(password);
      if (pErr) {
        res.status(400).json({ error: pErr });
        return;
      }

      const envAdmin = getEnvAdminCredentials();
      if (envAdmin && envAdmin.username === username) {
        res.status(400).json({ error: 'ชื่อผู้ใช้นี้ซ้ำกับบัญชีผู้ดูแลจากค่าสภาพแวดล้อมของเซิร์ฟเวอร์' });
        return;
      }

      const summary = await withSheetLock(spreadsheetId, async (): Promise<ShopUserSummary> => {
        const { shopUsers } = await readAllSheetDataRaw(token, spreadsheetId);
        if (shopUsers.some((u) => u.username === username)) {
          throw new Error(`ชื่อผู้ใช้ "${username}" มีอยู่ในระบบแล้ว`);
        }

        const now = new Date().toISOString();
        const nextUser: ShopUserRecord = {
          id: makeId('usr'),
          username,
          displayName,
          role,
          active: true,
          passwordHash: hashPassword(password),
          createdAt: now,
          updatedAt: now,
        };

        await upsertSettingValue(
          token,
          spreadsheetId,
          'shopUsers',
          JSON.stringify([...shopUsers, nextUser])
        );

        await appendAuditLog(token, spreadsheetId, {
          action: 'CREATE_USER',
          entityType: 'Users',
          entityId: nextUser.id,
          summary: `เพิ่มบัญชีผู้ใช้ ${nextUser.username} (${nextUser.role})`,
          actorEmail: req.username ? `${req.username} (${req.ownerEmail})` : req.ownerEmail!,
          detailsJson: JSON.stringify({
            id: nextUser.id,
            username: nextUser.username,
            displayName: nextUser.displayName,
            role: nextUser.role,
          }),
        });

        return {
          id: nextUser.id,
          username: nextUser.username,
          displayName: nextUser.displayName,
          role: nextUser.role,
          active: nextUser.active,
          createdAt: nextUser.createdAt,
          updatedAt: nextUser.updatedAt,
        };
      });

      res.json(summary);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message || 'เพิ่มบัญชีผู้ใช้ไม่สำเร็จ' });
    }
  });

  app.put('/api/shop/users/:id', requireOwnerSession, requireOwnerRole, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const updated = await withSheetLock(spreadsheetId, async (): Promise<ShopUserSummary | null> => {
        const { shopUsers } = await readAllSheetDataRaw(token, spreadsheetId);
        const idx = shopUsers.findIndex((u) => u.id === id);
        if (idx < 0) return null;

        const existing = shopUsers[idx];
        const nextDisplayName =
          typeof req.body?.displayName === 'string' && req.body.displayName.trim()
            ? req.body.displayName.trim()
            : existing.displayName;
        const nextRole: ShopUserRole =
          req.body?.role === 'owner'
            ? 'owner'
            : req.body?.role === 'staff'
              ? 'staff'
              : existing.role;
        const nextActive =
          typeof req.body?.active === 'boolean' ? req.body.active : existing.active;
        const nextPasswordRaw =
          typeof req.body?.password === 'string' ? req.body.password : '';

        let nextPasswordHash = existing.passwordHash;
        if (nextPasswordRaw.length > 0) {
          const pErr = validatePassword(nextPasswordRaw);
          if (pErr) throw new Error(pErr);
          nextPasswordHash = hashPassword(nextPasswordRaw);
        }

        const nextRecord: ShopUserRecord = {
          ...existing,
          displayName: nextDisplayName,
          role: nextRole,
          active: nextActive,
          passwordHash: nextPasswordHash,
          updatedAt: new Date().toISOString(),
        };

        const nextList = [...shopUsers];
        nextList[idx] = nextRecord;

        const activeOwnersAfter = nextList.filter((u) => u.role === 'owner' && u.active).length;
        if (!getEnvAdminCredentials() && existing.role === 'owner' && existing.active && activeOwnersAfter === 0) {
          throw new Error('ไม่สามารถปิดใช้งานหรือลดสิทธิ์ผู้ดูแล (Owner) คนสุดท้ายของระบบได้');
        }

        await upsertSettingValue(token, spreadsheetId, 'shopUsers', JSON.stringify(nextList));

        await appendAuditLog(token, spreadsheetId, {
          action: 'UPDATE_USER',
          entityType: 'Users',
          entityId: nextRecord.id,
          summary: `แก้ไขบัญชีผู้ใช้ ${nextRecord.username}${nextPasswordRaw ? ' (เปลี่ยนรหัสผ่าน)' : ''}`,
          actorEmail: req.username ? `${req.username} (${req.ownerEmail})` : req.ownerEmail!,
          detailsJson: JSON.stringify({
            id: nextRecord.id,
            username: nextRecord.username,
            displayName: nextRecord.displayName,
            role: nextRecord.role,
            active: nextRecord.active,
            passwordChanged: Boolean(nextPasswordRaw),
          }),
        });

        return {
          id: nextRecord.id,
          username: nextRecord.username,
          displayName: nextRecord.displayName,
          role: nextRecord.role,
          active: nextRecord.active,
          createdAt: nextRecord.createdAt,
          updatedAt: nextRecord.updatedAt,
        };
      });

      if (!updated) {
        res.status(404).json({ error: 'ไม่พบบัญชีผู้ใช้นี้' });
        return;
      }
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message || 'แก้ไขบัญชีผู้ใช้ไม่สำเร็จ' });
    }
  });

  app.delete('/api/shop/users/:id', requireOwnerSession, requireOwnerRole, async (req: AuthedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async (): Promise<'not_found' | 'deleted'> => {
        const { shopUsers } = await readAllSheetDataRaw(token, spreadsheetId);
        const target = shopUsers.find((u) => u.id === id);
        if (!target) return 'not_found';

        if (req.username && target.username === req.username) {
          throw new Error('ไม่สามารถลบบัญชีที่กำลังเข้าสู่ระบบอยู่ได้');
        }

        const nextList = shopUsers.filter((u) => u.id !== id);
        const activeOwnersAfter = nextList.filter((u) => u.role === 'owner' && u.active).length;
        if (!getEnvAdminCredentials() && target.role === 'owner' && target.active && activeOwnersAfter === 0) {
          throw new Error('ไม่สามารถลบผู้ดูแล (Owner) คนสุดท้ายของระบบได้');
        }

        await upsertSettingValue(token, spreadsheetId, 'shopUsers', JSON.stringify(nextList));

        await appendAuditLog(token, spreadsheetId, {
          action: 'DELETE_USER',
          entityType: 'Users',
          entityId: target.id,
          summary: `ลบบัญชีผู้ใช้ ${target.username}`,
          actorEmail: req.username ? `${req.username} (${req.ownerEmail})` : req.ownerEmail!,
          detailsJson: JSON.stringify({ id: target.id, username: target.username }),
        });

        return 'deleted';
      });

      if (result === 'not_found') {
        res.status(404).json({ error: 'ไม่พบบัญชีผู้ใช้นี้' });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message || 'ลบบัญชีผู้ใช้ไม่สำเร็จ' });
    }
  });

  // --- LEGACY & BACKUP JSON IMPORT ---
  app.post('/api/shop/import-json', requireOwnerSession, requireOwnerRole, async (req: AuthedRequest, res: Response) => {
    try {
      const rawPayload = req.body?.payload;
      const duplicatePolicy: DuplicatePolicy =
        req.body?.duplicatePolicy === 'update'
          ? 'update'
          : req.body?.duplicatePolicy === 'cancel'
            ? 'cancel'
            : 'skip';

      if (!rawPayload || typeof rawPayload !== 'object') {
        res.status(400).json({ error: 'รูปแบบไฟล์ JSON ไม่ถูกต้อง' });
        return;
      }

      const src =
        rawPayload.data && typeof rawPayload.data === 'object' ? rawPayload.data : rawPayload;
      const token = req.googleAccessToken!;
      const spreadsheetId = req.spreadsheetId!;

      const result = await withSheetLock(spreadsheetId, async (): Promise<LegacyImportResult> => {
        const { data: existing } = await readAllSheetDataRaw(token, spreadsheetId);
        const now = new Date().toISOString();

        const summary: LegacyImportResult = {
          total: 0,
          imported: 0,
          updated: 0,
          skipped: 0,
          errors: [],
        };

        const existingMap: Record<TabName, Set<string>> = {
          Products: new Set(existing.products.map((x) => x.id)),
          Suppliers: new Set(existing.suppliers.map((x) => x.id)),
          Customers: new Set(existing.customers.map((x) => x.id)),
          Purchases: new Set(existing.purchases.map((x) => x.id)),
          Loads: new Set(existing.loads.map((x) => x.id)),
          Bills: new Set(existing.bills.map((x) => x.id)),
          Collections: new Set(existing.collections.map((x) => x.id)),
          Claims: new Set(existing.claims.map((x) => x.id)),
          Expenses: new Set(existing.expenses.map((x) => x.id)),
          Settings: new Set(),
          AuditLog: new Set(),
        };

        const processEntity = async <T extends { id: string }>(
          tab: TabName,
          rawList: unknown,
          mapper: (raw: Record<string, unknown>, idx: number) => T | null
        ) => {
          const arr = Array.isArray(rawList) ? rawList : [];
          const toAppend: unknown[][] = [];
          for (let i = 0; i < arr.length; i++) {
            summary.total++;
            const rawItem = arr[i];
            if (!rawItem || typeof rawItem !== 'object') {
              summary.errors.push(`${tab} ลำดับ ${i + 1}: ข้อมูลไม่ใช่อ็อบเจ็กต์`);
              continue;
            }
            try {
              const mapped = mapper(rawItem as Record<string, unknown>, i);
              if (!mapped) {
                summary.errors.push(`${tab} ลำดับ ${i + 1}: ข้อมูลไม่สมบูรณ์`);
                continue;
              }
              const isDup = existingMap[tab].has(mapped.id);
              if (isDup) {
                if (duplicatePolicy === 'cancel') {
                  throw new Error(`DUPLICATE_ABORT:${tab}:${mapped.id}`);
                }
                if (duplicatePolicy === 'skip') {
                  summary.skipped++;
                  continue;
                }
                if (duplicatePolicy === 'update') {
                  await updateRowById(token, spreadsheetId, tab, mapped.id, { ...mapped });
                  summary.updated++;
                  continue;
                }
              }
              existingMap[tab].add(mapped.id);
              toAppend.push(rowFromRecord(tab, { ...mapped }, spreadsheetId));
              summary.imported++;
            } catch (err: unknown) {
              const msg = (err as Error).message;
              if (msg.startsWith('DUPLICATE_ABORT:')) throw err;
              summary.errors.push(`${tab} ลำดับ ${i + 1}: ${msg}`);
            }
          }
          if (toAppend.length > 0) {
            await appendRows(token, spreadsheetId, tab, toAppend);
          }
        };

        try {
          await processEntity<Product>('Products', src.products, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_prod_${i + 1}`;
            const name = String(r.name || '').trim();
            if (!name) return null;
            return {
              id,
              code: String(r.code || `P${String(i + 1).padStart(3, '0')}`),
              name,
              unitKg: Number(r.unitKg ?? 10) || 10,
              active: r.active !== false && String(r.active) !== 'false',
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Supplier>('Suppliers', src.suppliers, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_sup_${i + 1}`;
            const name = String(r.name || '').trim();
            if (!name) return null;
            return {
              id,
              code: String(r.code || `S${String(i + 1).padStart(3, '0')}`),
              name,
              phone: String(r.phone || ''),
              note: String(r.note || ''),
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Customer>('Customers', src.customers, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_cust_${i + 1}`;
            const name = String(r.name || '').trim();
            if (!name) return null;
            return {
              id,
              code: String(r.code || `C${String(i + 1).padStart(3, '0')}`),
              name,
              phone: String(r.phone || ''),
              note: String(r.note || ''),
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Purchase>('Purchases', src.purchases, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_pur_${i + 1}`;
            const qty = Number(r.qty ?? 0);
            const unitKg = Number(r.unitKg ?? 10) || 10;
            const totalKg = Number(r.totalKg ?? qty * unitKg);
            const pricePerKg = Number(r.pricePerKg ?? r.price ?? 0);
            const totalAmount = Number(r.totalAmount ?? r.total ?? totalKg * pricePerKg);
            return {
              id,
              date: normalizeDateISO(r.date),
              productId: String(r.productId || ''),
              supplierId: String(r.supplierId || ''),
              qty,
              unitKg,
              totalKg,
              pricePerKg,
              totalAmount,
              note: String(r.note || ''),
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Load>('Loads', src.loads, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_load_${i + 1}`;
            return {
              id,
              date: normalizeDateISO(r.date),
              loadType: String(r.loadType || 'ส่งลูกค้า'),
              productId: String(r.productId || ''),
              customerId: String(r.customerId || ''),
              totalKg: Number(r.totalKg ?? r.weightKg ?? 0),
              vehicle: String(r.vehicle || ''),
              note: String(r.note || ''),
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Bill>('Bills', src.bills, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_bill_${i + 1}`;
            const loadId = String(r.loadId || '').trim();
            const weightKg = Number(r.weightKg ?? r.kg ?? 0);
            const pricePerKg = Number(r.pricePerKg ?? r.price ?? 0);
            const totalAmount = Number(r.totalAmount ?? r.total ?? weightKg * pricePerKg);
            const billNo = String(r.billNo || '').trim() || `OLD-${i + 1}`;
            const legacy =
              r.legacy !== undefined
                ? r.legacy === true || String(r.legacy) === 'true'
                : !loadId;
            return {
              id,
              billNo,
              date: normalizeDateISO(r.date),
              loadId,
              productId: String(r.productId || ''),
              customerId: String(r.customerId || ''),
              weightKg,
              pricePerKg,
              totalAmount,
              note: String(r.note || ''),
              legacy,
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Collection>('Collections', src.collections, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_col_${i + 1}`;
            const method = (['สด', 'โอน', 'เช็ค'].includes(String(r.method))
              ? String(r.method)
              : 'สด') as CollectionMethod;
            const status = (String(r.status) === 'ค้างเก็บ'
              ? 'ค้างเก็บ'
              : 'เก็บแล้ว') as CollectionStatus;
            return {
              id,
              date: normalizeDateISO(r.date),
              billId: String(r.billId || ''),
              billNo: String(r.billNo || ''),
              billDate: r.billDate ? normalizeDateISO(r.billDate) : '',
              customerId: String(r.customerId || ''),
              productId: String(r.productId || ''),
              amount: Number(r.amount ?? 0),
              method,
              status,
              note: String(r.note || ''),
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Claim>('Claims', src.claims, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_claim_${i + 1}`;
            const status = (['รอดำเนินการ', 'ชดเชยแล้ว', 'ไม่อนุมัติ'].includes(String(r.status))
              ? String(r.status)
              : 'รอดำเนินการ') as ClaimStatus;
            return {
              id,
              date: normalizeDateISO(r.date),
              productId: String(r.productId || ''),
              supplierId: String(r.supplierId || ''),
              weightKg: Number(r.weightKg ?? 0),
              reason: String(r.reason || 'อื่น ๆ'),
              claimAmount: Number(r.claimAmount ?? 0),
              status,
              deductStock: r.deductStock === true || String(r.deductStock) === 'true',
              note: String(r.note || ''),
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });

          await processEntity<Expense>('Expenses', src.expenses, (r, i) => {
            const id = String(r.id || '').trim() || `legacy_exp_${i + 1}`;
            return {
              id,
              date: normalizeDateISO(r.date),
              category: String(r.category || 'อื่นๆ'),
              amount: Number(r.amount ?? 0),
              description: String(r.description || ''),
              note: String(r.note || ''),
              createdAt: String(r.createdAt || now),
              updatedAt: String(r.updatedAt || now),
            };
          });
        } catch (err: unknown) {
          const msg = (err as Error).message;
          if (msg.startsWith('DUPLICATE_ABORT:')) {
            summary.errors.push(`ยกเลิกการนำเข้าเนื่องจากพบ ID ซ้ำ (${msg.replace('DUPLICATE_ABORT:', '')})`);
            return summary;
          }
          throw err;
        }

        await appendAuditLog(token, spreadsheetId, {
          action: 'IMPORT_JSON',
          entityType: 'System',
          entityId: 'legacy_import',
          summary: `นำเข้าข้อมูล JSON: ทั้งหมด ${summary.total}, ใหม่ ${summary.imported}, อัปเดต ${summary.updated}, ข้าม ${summary.skipped}`,
          actorEmail: req.ownerEmail!,
          detailsJson: JSON.stringify(summary),
        });

        return summary;
      });

      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message || 'นำเข้าข้อมูลไม่สำเร็จ' });
    }
  });

  // =========================================================================
  // VITE / STATIC SERVING
  // =========================================================================
  if (process.env.NODE_ENV !== 'production') {
    const vite = await import('vite');
    const viteServer = await vite.createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(viteServer.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Onion & Garlic Shop Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
