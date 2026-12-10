import type {
  Bill,
  Claim,
  Collection,
  Customer,
  DuplicatePolicy,
  Expense,
  LegacyImportResult,
  Load,
  Product,
  Purchase,
  ShopData,
  ShopSettings,
  ShopUserRole,
  ShopUserSummary,
  Supplier,
} from '../types/shop';
import { ApiError } from './apiError';
import { directSheetsApi, setOnDirectSessionExpired } from './directSheetsClient';
import { getGoogleAccessToken } from './googleAuth';

export { ApiError };

let cachedSessionToken: string | null = null;
let onSessionExpiredCallback: (() => void) | null = null;
let transportMode: 'server' | 'direct' = 'server';

export function setSessionToken(token: string | null): void {
  cachedSessionToken = token;
}

export function getSessionToken(): string | null {
  return cachedSessionToken;
}

export function setOnSessionExpired(cb: (() => void) | null): void {
  onSessionExpiredCallback = cb;
  setOnDirectSessionExpired(cb);
}

function encodeTokenForTransport(token: string): string {
  try {
    return btoa(token);
  } catch {
    return token;
  }
}

async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  requireAuth = true,
  googleTokenOverride?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (requireAuth && cachedSessionToken && !headers['x-session-token']) {
    headers['x-session-token'] = cachedSessionToken;
  }

  const googleToken = googleTokenOverride || getGoogleAccessToken();

  const method = (options.method || 'GET').toUpperCase();
  let body = options.body;
  if (method !== 'GET' && method !== 'HEAD') {
    let parsedBody: Record<string, unknown> = {};
    if (typeof body === 'string' && body.trim().length > 0) {
      try {
        parsedBody = JSON.parse(body) as Record<string, unknown>;
      } catch {
        parsedBody = {};
      }
    }
    if (requireAuth && cachedSessionToken && !parsedBody.sessionToken) {
      parsedBody.sessionToken = cachedSessionToken;
    }
    if (googleToken && !parsedBody.gt) {
      parsedBody.gt = encodeTokenForTransport(googleToken);
    }
    body = JSON.stringify(parsedBody);
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      method,
      headers,
      body,
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้', 503, false, true);
  }

  const text = await res.text();
  const trimmedText = text.trim();
  let json: Record<string, unknown> = {};
  let isNonJsonResponse = trimmedText.length === 0;
  let isHtmlProxyResponse = false;
  if (!isNonJsonResponse) {
    try {
      json = JSON.parse(trimmedText) as Record<string, unknown>;
    } catch {
      isNonJsonResponse = true;
      isHtmlProxyResponse = trimmedText.startsWith('<');
      const cleanText = isHtmlProxyResponse
        ? `พร็อกซีปฏิเสธคำขอ (HTTP ${res.status})`
        : trimmedText;
      json = { error: cleanText || 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์' };
    }
  }

  if (res.ok && isNonJsonResponse) {
    throw new ApiError(
      'พร็อกซีส่งคืนหน้าเว็บแทนข้อมูล API',
      res.status,
      false,
      true
    );
  }

  if (!res.ok) {
    const proxyBlocked =
      res.status === 405 ||
      (isNonJsonResponse &&
        (res.status === 403 || res.status === 404 || res.status >= 500));

    if (res.status === 401 && requireAuth && !proxyBlocked) {
      onSessionExpiredCallback?.();
    }
    throw new ApiError(
      String(json.error || `เกิดข้อผิดพลาด (${res.status})`),
      res.status,
      Boolean(json.requiresConfirmation),
      proxyBlocked,
      Boolean(json.requiresGoogleBridge)
    );
  }

  return json as unknown as T;
}

async function withProxyFallback<T>(
  serverFn: () => Promise<T>,
  directFn: () => Promise<T>
): Promise<T> {
  if (transportMode === 'direct') {
    return directFn();
  }
  try {
    return await serverFn();
  } catch (err: unknown) {
    if (err instanceof ApiError && err.isProxyBlocked) {
      transportMode = 'direct';
      return directFn();
    }
    throw err;
  }
}

export interface GoogleLoginResponse {
  sessionToken: string;
  expiresAt: number;
  email: string;
  name: string;
  picture: string;
  username?: string;
  role?: ShopUserRole;
  authMethod?: 'google' | 'password';
  spreadsheetId: string;
  createdNewSpreadsheet: boolean;
}

export interface PasswordStatusResponse {
  hasServiceAccount: boolean;
  serviceAccountEmail: string;
  hasGoogleAccess: boolean;
  hasEnvPasscode: boolean;
  needsInitialSetup: boolean;
  userCount: number;
}

const SERVER_ONLY_PROXY_ERROR =
  'การเข้าสู่ระบบหรือจัดการบัญชี User / Password ต้องทำงานผ่านเซิร์ฟเวอร์แอป (กรุณาเปิดผ่าน Development URL หรือรัน node server.ts)';

async function serverOnlyCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof ApiError && err.isProxyBlocked) {
      throw new ApiError(SERVER_ONLY_PROXY_ERROR, err.status || 405, false, true);
    }
    throw err;
  }
}

export const api = {
  loginWithGoogle: async (
    firebaseIdToken?: string,
    spreadsheetId?: string,
    googleAccessToken?: string | null
  ): Promise<GoogleLoginResponse> => {
    const token = googleAccessToken || getGoogleAccessToken() || undefined;
    transportMode = 'server';
    try {
      const res = await apiFetch<GoogleLoginResponse>(
        '/api/auth/google-login',
        {
          method: 'POST',
          body: JSON.stringify({ firebaseIdToken, spreadsheetId }),
        },
        false,
        token
      );
      directSheetsApi.syncDirectAuthContext({
        email: res.email,
        expiresAt: res.expiresAt,
        spreadsheetId: res.spreadsheetId,
      });
      return res;
    } catch (err: unknown) {
      if (err instanceof ApiError && err.isProxyBlocked) {
        transportMode = 'direct';
        return directSheetsApi.loginWithGoogle(spreadsheetId, token);
      }
      throw err;
    }
  },

  getPasswordStatus: (
    spreadsheetId?: string,
    googleAccessToken?: string | null,
    firebaseIdToken?: string
  ): Promise<PasswordStatusResponse> =>
    serverOnlyCall(() =>
      apiFetch<PasswordStatusResponse>(
        '/api/auth/password-status',
        {
          method: 'POST',
          body: JSON.stringify({ spreadsheetId, firebaseIdToken }),
        },
        false,
        googleAccessToken
      )
    ),

  setupPasswordAdmin: (payload: {
    username: string;
    displayName?: string;
    password: string;
    spreadsheetId?: string;
    firebaseIdToken?: string;
    googleAccessToken?: string | null;
  }): Promise<GoogleLoginResponse> =>
    serverOnlyCall(async () => {
      transportMode = 'server';
      const token = payload.googleAccessToken || getGoogleAccessToken() || undefined;
      return apiFetch<GoogleLoginResponse>(
        '/api/auth/setup-password',
        {
          method: 'POST',
          body: JSON.stringify({
            username: payload.username,
            displayName: payload.displayName,
            password: payload.password,
            spreadsheetId: payload.spreadsheetId,
            firebaseIdToken: payload.firebaseIdToken,
          }),
        },
        false,
        token
      );
    }),

  loginWithPassword: (payload: {
    username: string;
    password: string;
    spreadsheetId?: string;
    firebaseIdToken?: string;
    googleAccessToken?: string | null;
  }): Promise<GoogleLoginResponse> =>
    serverOnlyCall(async () => {
      transportMode = 'server';
      const token = payload.googleAccessToken || getGoogleAccessToken() || undefined;
      return apiFetch<GoogleLoginResponse>(
        '/api/auth/password-login',
        {
          method: 'POST',
          body: JSON.stringify({
            username: payload.username,
            password: payload.password,
            spreadsheetId: payload.spreadsheetId,
            firebaseIdToken: payload.firebaseIdToken,
          }),
        },
        false,
        token
      );
    }),

  logout: async () => {
    if (transportMode === 'direct') {
      transportMode = 'server';
      return directSheetsApi.logout();
    }
    try {
      return await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, true);
    } finally {
      transportMode = 'server';
      await directSheetsApi.logout();
    }
  },

  verifySession: () =>
    withProxyFallback(
      async () => {
        const res = await apiFetch<{
          valid: boolean;
          email: string;
          username?: string;
          name?: string;
          role?: ShopUserRole;
          authMethod?: 'google' | 'password';
          expiresAt: number;
          spreadsheetId?: string;
        }>('/api/auth/verify', { method: 'POST' }, true);
        directSheetsApi.syncDirectAuthContext({
          email: res.email,
          expiresAt: res.expiresAt,
          spreadsheetId: res.spreadsheetId,
        });
        return res;
      },
      () => directSheetsApi.verifySession()
    ),

  connectSpreadsheet: (spreadsheetId: string) =>
    withProxyFallback(
      async () => {
        const res = await apiFetch<{ spreadsheetId: string; spreadsheetUrl: string }>(
          '/api/shop/connect-spreadsheet',
          {
            method: 'POST',
            body: JSON.stringify({ spreadsheetId }),
          }
        );
        directSheetsApi.syncDirectAuthContext({
          spreadsheetId: res.spreadsheetId,
          spreadsheetUrl: res.spreadsheetUrl,
        });
        return res;
      },
      () => directSheetsApi.connectSpreadsheet(spreadsheetId)
    ),

  getShopData: () =>
    withProxyFallback(
      async () => {
        const data = await apiFetch<ShopData>('/api/shop/data', { method: 'POST' });
        if (data.spreadsheetId) {
          directSheetsApi.syncDirectAuthContext({
            spreadsheetId: data.spreadsheetId,
            spreadsheetUrl: data.spreadsheetUrl,
          });
        }
        return data;
      },
      () => directSheetsApi.getShopData()
    ),

  // Products
  createProduct: (payload: Partial<Product>) =>
    withProxyFallback(
      () =>
        apiFetch<Product>('/api/shop/products', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createProduct(payload)
    ),
  updateProduct: (id: string, payload: Partial<Product>) =>
    withProxyFallback(
      () =>
        apiFetch<Product>(`/api/shop/products/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateProduct(id, payload)
    ),
  deleteProduct: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/products/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteProduct(id)
    ),

  // Suppliers
  createSupplier: (payload: Partial<Supplier>) =>
    withProxyFallback(
      () =>
        apiFetch<Supplier>('/api/shop/suppliers', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createSupplier(payload)
    ),
  updateSupplier: (id: string, payload: Partial<Supplier>) =>
    withProxyFallback(
      () =>
        apiFetch<Supplier>(`/api/shop/suppliers/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateSupplier(id, payload)
    ),
  deleteSupplier: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/suppliers/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteSupplier(id)
    ),

  // Customers
  createCustomer: (payload: Partial<Customer>) =>
    withProxyFallback(
      () =>
        apiFetch<Customer>('/api/shop/customers', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createCustomer(payload)
    ),
  updateCustomer: (id: string, payload: Partial<Customer>) =>
    withProxyFallback(
      () =>
        apiFetch<Customer>(`/api/shop/customers/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateCustomer(id, payload)
    ),
  deleteCustomer: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/customers/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteCustomer(id)
    ),

  // Purchases
  createPurchase: (payload: Partial<Purchase>) =>
    withProxyFallback(
      () =>
        apiFetch<Purchase>('/api/shop/purchases', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createPurchase(payload)
    ),
  updatePurchase: (id: string, payload: Partial<Purchase>) =>
    withProxyFallback(
      () =>
        apiFetch<Purchase>(`/api/shop/purchases/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updatePurchase(id, payload)
    ),
  deletePurchase: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/purchases/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deletePurchase(id)
    ),

  // Loads
  createLoad: (payload: Partial<Load>) =>
    withProxyFallback(
      () =>
        apiFetch<Load>('/api/shop/loads', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createLoad(payload)
    ),
  updateLoad: (id: string, payload: Partial<Load>) =>
    withProxyFallback(
      () =>
        apiFetch<Load>(`/api/shop/loads/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateLoad(id, payload)
    ),
  deleteLoad: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/loads/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteLoad(id)
    ),

  // Bills
  createBill: (payload: Partial<Bill> & { confirmOverLoad?: boolean }) =>
    withProxyFallback(
      () =>
        apiFetch<Bill>('/api/shop/bills', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createBill(payload)
    ),
  updateBill: (id: string, payload: Partial<Bill>) =>
    withProxyFallback(
      () =>
        apiFetch<Bill>(`/api/shop/bills/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateBill(id, payload)
    ),
  deleteBill: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/bills/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteBill(id)
    ),

  // Collections
  createCollection: (
    payload: Partial<Collection> & { useFifoGroup?: boolean; confirmOverpay?: boolean }
  ) =>
    withProxyFallback(
      () =>
        apiFetch<Collection[]>('/api/shop/collections', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createCollection(payload)
    ),
  updateCollection: (id: string, payload: Partial<Collection>) =>
    withProxyFallback(
      () =>
        apiFetch<Collection>(`/api/shop/collections/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateCollection(id, payload)
    ),
  deleteCollection: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/collections/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteCollection(id)
    ),

  // Claims
  createClaim: (payload: Partial<Claim>) =>
    withProxyFallback(
      () =>
        apiFetch<Claim>('/api/shop/claims', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createClaim(payload)
    ),
  updateClaim: (id: string, payload: Partial<Claim>) =>
    withProxyFallback(
      () =>
        apiFetch<Claim>(`/api/shop/claims/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateClaim(id, payload)
    ),
  deleteClaim: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/claims/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteClaim(id)
    ),

  // Expenses
  createExpense: (payload: Partial<Expense>) =>
    withProxyFallback(
      () =>
        apiFetch<Expense>('/api/shop/expenses', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.createExpense(payload)
    ),
  updateExpense: (id: string, payload: Partial<Expense>) =>
    withProxyFallback(
      () =>
        apiFetch<Expense>(`/api/shop/expenses/${encodeURIComponent(id)}/update`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateExpense(id, payload)
    ),
  deleteExpense: (id: string) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>(`/api/shop/expenses/${encodeURIComponent(id)}/delete`, {
          method: 'POST',
        }),
      () => directSheetsApi.deleteExpense(id)
    ),

  // Settings
  updateSettings: (payload: Partial<ShopSettings>) =>
    withProxyFallback(
      () =>
        apiFetch<{ ok: boolean }>('/api/shop/settings/update', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      () => directSheetsApi.updateSettings(payload)
    ),

  // Shop Users (server-only, scrypt hashes stored in Google Sheets Settings)
  createShopUser: (payload: {
    username: string;
    displayName?: string;
    role: ShopUserRole;
    password: string;
  }) =>
    serverOnlyCall(() =>
      apiFetch<ShopUserSummary>('/api/shop/users', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    ),
  updateShopUser: (
    id: string,
    payload: {
      displayName?: string;
      role?: ShopUserRole;
      active?: boolean;
      password?: string;
    }
  ) =>
    serverOnlyCall(() =>
      apiFetch<ShopUserSummary>(`/api/shop/users/${encodeURIComponent(id)}/update`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    ),
  deleteShopUser: (id: string) =>
    serverOnlyCall(() =>
      apiFetch<{ ok: boolean }>(`/api/shop/users/${encodeURIComponent(id)}/delete`, {
        method: 'POST',
      })
    ),

  // Import JSON
  importLegacyJson: (payload: unknown, duplicatePolicy: DuplicatePolicy) =>
    withProxyFallback(
      () =>
        apiFetch<LegacyImportResult>('/api/shop/import-json', {
          method: 'POST',
          body: JSON.stringify({ payload, duplicatePolicy }),
        }),
      () => directSheetsApi.importLegacyJson(payload, duplicatePolicy)
    ),
};
