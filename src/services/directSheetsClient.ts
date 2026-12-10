import type {
  AuditLogEntry,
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
  ShopData,
  ShopSettings,
  Supplier,
} from '../types/shop';
import {
  computeBillsWithCollections,
  getAvailableStockForProduct,
  normalizeDateISO,
  round2,
  round3,
} from '../utils/calculations';
import {
  buildShopDataFromBatchGet,
  colIndexToLetter,
  mapHeadersToCanonicalFields,
  quoteSheetRange,
  resolveSheetTabs,
  rowFromRecordForHeaders,
  SHEET_TABS,
  type SheetInfoItem,
  type TabName,
} from '../utils/sheetsParser';
import { ApiError } from './apiError';
import { getCachedGoogleUser, getGoogleAccessToken } from './googleAuth';
import { DEFAULT_SPREADSHEET_ID } from '../config/spreadsheetConfig';

const SPREADSHEET_TITLE = 'หอม & กระเทียม - ฐานข้อมูลร้าน';

// In-memory state only (never stored in localStorage/sessionStorage)
let activeSheet: { spreadsheetId: string; spreadsheetUrl: string } | null = null;
let directSession: { email: string; expiresAt: number } | null = null;
let onDirectSessionExpired: (() => void) | null = null;

const locks = new Map<string, Promise<unknown>>();
const tabTitlesCache = new Map<string, Map<TabName, string>>();
const tabHeadersCache = new Map<string, Map<TabName, string[]>>();

function cacheTabTitle(spreadsheetId: string, tab: TabName, actualTitle: string) {
  let map = tabTitlesCache.get(spreadsheetId);
  if (!map) {
    map = new Map<TabName, string>();
    tabTitlesCache.set(spreadsheetId, map);
  }
  map.set(tab, actualTitle);
}

function cacheTabHeaders(spreadsheetId: string, tab: TabName, headers: string[]) {
  let map = tabHeadersCache.get(spreadsheetId);
  if (!map) {
    map = new Map<TabName, string[]>();
    tabHeadersCache.set(spreadsheetId, map);
  }
  map.set(tab, headers);
}

async function withSheetLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  locks.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export function setOnDirectSessionExpired(cb: (() => void) | null): void {
  onDirectSessionExpired = cb;
}

function makeId(prefix: string): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function parseSpreadsheetId(input: string | undefined): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const urlMatch = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(raw);
  if (urlMatch) return urlMatch[1];
  return raw.replace(/[^a-zA-Z0-9-_]/g, '');
}

async function googleFetch<T>(
  url: string,
  accessToken: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text();
    let msg = `Google API Error (${res.status})`;
    try {
      const parsed = JSON.parse(errText);
      msg = parsed?.error?.message || msg;
    } catch {
      // ignore
    }
    if (res.status === 401) {
      msg = 'สิทธิ์เชื่อมต่อ Google Sheets หมดอายุ กรุณาเข้าสู่ระบบด้วย Google ใหม่อีกครั้ง';
      if (directSession) {
        directSession = null;
        onDirectSessionExpired?.();
      }
    } else if (res.status === 403) {
      if (
        msg.toLowerCase().includes('insufficient') ||
        errText.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT')
      ) {
        msg =
          'สิทธิ์เชื่อมต่อ Google Sheets / Google Drive ไม่ครบถ้วน (insufficient authentication scopes) กรุณาเข้าสู่ระบบด้วย Google ใหม่ แล้วติ๊กถูก (✓) ช่องอนุญาตทั้งหมดทั้ง Google Sheets และ Google Drive';
      } else {
        msg =
          'บัญชี Google นี้ไม่มีสิทธิ์เข้าถึงหรือแก้ไขไฟล์ Google Sheets นี้ กรุณาตรวจสอบว่าใช้บัญชีที่มีสิทธิ์ Editor หรือเป็นเจ้าของไฟล์';
      }
    } else if (res.status === 404) {
      msg = 'ไม่พบไฟล์ Google Spreadsheet ตาม ID ที่ระบุ กรุณาตรวจสอบ Spreadsheet ID อีกครั้ง';
    }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

async function resolveUserIdentity(
  accessToken: string
): Promise<{ email: string; name: string; picture: string }> {
  const cached = getCachedGoogleUser();
  if (cached?.email) {
    return {
      email: cached.email,
      name: cached.displayName || cached.email,
      picture: cached.photoURL || '',
    };
  }
  const info = await googleFetch<{
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  }>('https://www.googleapis.com/oauth2/v3/userinfo', accessToken);
  if (!info.email || info.email_verified === false) {
    throw new ApiError('ไม่สามารถยืนยันบัญชี Google ได้', 401);
  }
  return {
    email: info.email.toLowerCase().trim(),
    name: info.name || info.email,
    picture: info.picture || '',
  };
}

async function getActualTabTitle(
  accessToken: string,
  spreadsheetId: string,
  tab: TabName
): Promise<string> {
  const cached = tabTitlesCache.get(spreadsheetId)?.get(tab);
  if (cached) return cached;

  const meta = await googleFetch<{
    sheets: SheetInfoItem[];
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`,
    accessToken
  );

  const { tabToSheet } = resolveSheetTabs(meta.sheets || []);
  for (const [k, s] of tabToSheet.entries()) {
    cacheTabTitle(spreadsheetId, k, s.properties.title);
  }
  const found = tabToSheet.get(tab);
  if (found) return found.properties.title;

  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            addSheet: {
              properties: { title: tab, gridProperties: { frozenRowCount: 1 } },
            },
          },
        ],
      }),
    }
  );
  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      quoteSheetRange(tab, 'A1')
    )}?valueInputOption=RAW`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [[...SHEET_TABS[tab]]] }),
    }
  );
  cacheTabTitle(spreadsheetId, tab, tab);
  cacheTabHeaders(spreadsheetId, tab, [...SHEET_TABS[tab]]);
  return tab;
}

function rowFromRecord(
  tab: TabName,
  record: Record<string, unknown>,
  spreadsheetId?: string
): unknown[] {
  const targetId = spreadsheetId || activeSheet?.spreadsheetId;
  const cachedHeaders = targetId ? tabHeadersCache.get(targetId)?.get(tab) : undefined;
  return rowFromRecordForHeaders(tab, cachedHeaders, record);
}

async function appendRows(
  accessToken: string,
  spreadsheetId: string,
  tab: TabName,
  rows: unknown[][]
): Promise<void> {
  if (rows.length === 0) return;
  const actualTitle = await getActualTabTitle(accessToken, spreadsheetId, tab);
  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(quoteSheetRange(actualTitle, 'A1'))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ values: rows }),
    }
  );
}

async function upsertSettingValue(
  accessToken: string,
  spreadsheetId: string,
  key: string,
  value: string
): Promise<void> {
  const actualTitle = await getActualTabTitle(accessToken, spreadsheetId, 'Settings');
  const res = await googleFetch<{ values?: unknown[][] }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(quoteSheetRange(actualTitle, 'A:C'))}`,
    accessToken
  );
  const rows = res.values || [];
  const now = new Date().toISOString();
  let foundRow = -1;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i]?.[0] || '').trim() === key) {
      foundRow = i + 1;
      break;
    }
  }
  if (foundRow > 0) {
    await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(quoteSheetRange(actualTitle, `A${foundRow}:C${foundRow}`))}?valueInputOption=RAW`,
      accessToken,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [[key, value, now]] }),
      }
    );
  } else {
    await appendRows(accessToken, spreadsheetId, 'Settings', [[key, value, now]]);
  }
}

async function updateRowById(
  accessToken: string,
  spreadsheetId: string,
  tab: TabName,
  id: string,
  record: Record<string, unknown>
): Promise<boolean> {
  const actualTitle = await getActualTabTitle(accessToken, spreadsheetId, tab);
  const res = await googleFetch<{ values?: unknown[][] }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(quoteSheetRange(actualTitle, 'A:ZZ'))}`,
    accessToken
  );
  const rows = res.values || [];
  if (rows.length === 0) return false;

  const headers = mapHeadersToCanonicalFields(tab, rows[0] || []);
  cacheTabHeaders(spreadsheetId, tab, headers);

  let idColIdx = headers.indexOf('id');
  if (idColIdx < 0) idColIdx = 0;

  let targetRow = -1;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i]?.[idColIdx] || '').trim() === id) {
      targetRow = i + 1;
      break;
    }
  }
  if (targetRow === -1) return false;

  const existingRow = rows[targetRow - 1] || [];
  const nextRow = rowFromRecordForHeaders(tab, headers, record, existingRow);
  const endCol = colIndexToLetter(Math.max(headers.length, SHEET_TABS[tab].length));

  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(quoteSheetRange(actualTitle, `A${targetRow}:${endCol}${targetRow}`))}?valueInputOption=RAW`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [nextRow] }),
    }
  );
  return true;
}

async function deleteRowById(
  accessToken: string,
  spreadsheetId: string,
  tab: TabName,
  sheetId: number,
  id: string
): Promise<boolean> {
  const actualTitle = await getActualTabTitle(accessToken, spreadsheetId, tab);
  const res = await googleFetch<{ values?: unknown[][] }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(quoteSheetRange(actualTitle, 'A:ZZ'))}`,
    accessToken
  );
  const rows = res.values || [];
  if (rows.length === 0) return false;

  const headers = mapHeadersToCanonicalFields(tab, rows[0] || []);
  let idColIdx = headers.indexOf('id');
  if (idColIdx < 0) idColIdx = 0;

  let zeroBasedIndex = -1;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i]?.[idColIdx] || '').trim() === id) {
      zeroBasedIndex = i;
      break;
    }
  }
  if (zeroBasedIndex === -1) return false;

  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId,
                dimension: 'ROWS',
                startIndex: zeroBasedIndex,
                endIndex: zeroBasedIndex + 1,
              },
            },
          },
        ],
      }),
    }
  );
  return true;
}

async function appendAuditLog(
  accessToken: string,
  spreadsheetId: string,
  entry: Omit<AuditLogEntry, 'id' | 'timestamp'>
): Promise<void> {
  const id = `log_${crypto.randomUUID().slice(0, 10)}`;
  const timestamp = new Date().toISOString();
  await appendRows(accessToken, spreadsheetId, 'AuditLog', [
    rowFromRecord(
      'AuditLog',
      {
        id,
        timestamp,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        summary: entry.summary,
        actorEmail: entry.actorEmail,
        detailsJson: entry.detailsJson,
      },
      spreadsheetId
    ),
  ]);
}

async function findAppSpreadsheet(accessToken: string): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
} | null> {
  const q1 = encodeURIComponent(
    `appProperties has { key='onionGarlicShopApp' and value='v1' } and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`
  );
  const data1 = await googleFetch<{
    files?: Array<{ id: string; name: string; webViewLink?: string }>;
  }>(
    `https://www.googleapis.com/drive/v3/files?q=${q1}&fields=files(id,name,webViewLink)&orderBy=createdTime desc`,
    accessToken
  );
  if (data1.files && data1.files.length > 0) {
    const f = data1.files[0];
    return {
      spreadsheetId: f.id,
      spreadsheetUrl: f.webViewLink || `https://docs.google.com/spreadsheets/d/${f.id}/edit`,
    };
  }

  const q2 = encodeURIComponent(
    `name = '${SPREADSHEET_TITLE}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`
  );
  const data2 = await googleFetch<{
    files?: Array<{ id: string; name: string; webViewLink?: string }>;
  }>(
    `https://www.googleapis.com/drive/v3/files?q=${q2}&fields=files(id,name,webViewLink)&orderBy=createdTime desc`,
    accessToken
  );
  if (data2.files && data2.files.length > 0) {
    const f = data2.files[0];
    return {
      spreadsheetId: f.id,
      spreadsheetUrl: f.webViewLink || `https://docs.google.com/spreadsheets/d/${f.id}/edit`,
    };
  }

  return null;
}

async function ensureMissingTabsAndHeaders(
  accessToken: string,
  spreadsheetId: string,
  ownerEmail = ''
): Promise<void> {
  const meta = await googleFetch<{
    sheets: SheetInfoItem[];
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`,
    accessToken
  );

  const { tabToSheet } = resolveSheetTabs(meta.sheets || []);
  for (const [k, s] of tabToSheet.entries()) {
    cacheTabTitle(spreadsheetId, k, s.properties.title);
  }

  const missingTabs = (Object.keys(SHEET_TABS) as TabName[]).filter((t) => !tabToSheet.has(t));

  if (missingTabs.length > 0) {
    await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          requests: missingTabs.map((title) => ({
            addSheet: {
              properties: { title, gridProperties: { frozenRowCount: 1 } },
            },
          })),
        }),
      }
    );

    await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: missingTabs.map((tab) => {
            cacheTabTitle(spreadsheetId, tab, tab);
            cacheTabHeaders(spreadsheetId, tab, [...SHEET_TABS[tab]]);
            return {
              range: quoteSheetRange(tab, 'A1'),
              values: [[...SHEET_TABS[tab]]],
            };
          }),
        }),
      }
    );
  }

  const prodTitle = tabToSheet.get('Products')?.properties.title || 'Products';
  const settingsTitle = tabToSheet.get('Settings')?.properties.title || 'Settings';

  const checkRes = await googleFetch<{
    valueRanges: Array<{ values?: unknown[][] }>;
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?ranges=${encodeURIComponent(
      quoteSheetRange(prodTitle, 'A:Z')
    )}&ranges=${encodeURIComponent(quoteSheetRange(settingsTitle, 'A:C'))}`,
    accessToken
  );

  const now = new Date().toISOString();
  const prodRows = checkRes.valueRanges[0]?.values || [];
  if (prodRows.length > 0) {
    cacheTabHeaders(spreadsheetId, 'Products', mapHeadersToCanonicalFields('Products', prodRows[0]));
  }
  if (prodRows.length <= 1) {
    const seedProducts: unknown[][] = [];
    if (prodRows.length === 0) seedProducts.push([...SHEET_TABS.Products]);
    seedProducts.push(
      ['prod_onion', 'P001', 'หอมหัวใหญ่', 10, 'true', now, now],
      ['prod_garlic', 'P002', 'กระเทียม', 10, 'true', now, now]
    );
    await appendRows(accessToken, spreadsheetId, 'Products', seedProducts);
  }

  const settingRows = checkRes.valueRanges[1]?.values || [];
  const existingKeys = new Set(settingRows.slice(1).map((r) => String(r?.[0] || '').trim()));
  const defaultSettings: Array<[string, string]> = [
    ['ownerEmail', ownerEmail.toLowerCase().trim()],
    [
      'expenseCategories',
      JSON.stringify([
        'ค่าขนส่ง',
        'ค่าแรง',
        'ค่าน้ำมัน',
        'ค่าเช่า',
        'ค่าน้ำ/ไฟ',
        'วัสดุสิ้นเปลือง',
        'ซ่อมบำรุง',
        'อื่นๆ',
      ]),
    ],
    ['loadTypes', JSON.stringify(['ส่งลูกค้า'])],
    ['claimReasons', JSON.stringify(['ช้ำ/เสียหาย', 'น้ำหนักขาด', 'คุณภาพไม่ตรง', 'อื่น ๆ'])],
    ['sessionTimeoutMinutes', '480'],
    ['costMethod', 'UNSPECIFIED'],
    ['lastBackupDate', ''],
    ['schemaVersion', '1'],
  ];

  const missingSettings: unknown[][] = [];
  if (settingRows.length === 0) missingSettings.push([...SHEET_TABS.Settings]);
  for (const [k, v] of defaultSettings) {
    if (!existingKeys.has(k) && (k !== 'ownerEmail' || v)) {
      missingSettings.push([k, v, now]);
    }
  }
  if (missingSettings.length > 0) {
    await appendRows(accessToken, spreadsheetId, 'Settings', missingSettings);
  }
}

async function ensureSpreadsheetInitialized(
  accessToken: string,
  ownerEmail: string,
  preferredSpreadsheetId?: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string; createdNew: boolean }> {
  const explicitId = parseSpreadsheetId(preferredSpreadsheetId || DEFAULT_SPREADSHEET_ID);
  if (explicitId) {
    const meta = await googleFetch<{
      spreadsheetId: string;
      spreadsheetUrl?: string;
    }>(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(explicitId)}?fields=spreadsheetId,spreadsheetUrl`,
      accessToken
    );
    await ensureMissingTabsAndHeaders(accessToken, meta.spreadsheetId, ownerEmail);
    return {
      spreadsheetId: meta.spreadsheetId,
      spreadsheetUrl:
        meta.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${meta.spreadsheetId}/edit`,
      createdNew: false,
    };
  }

  const existing = await findAppSpreadsheet(accessToken);
  if (existing) {
    await ensureMissingTabsAndHeaders(accessToken, existing.spreadsheetId, ownerEmail);
    return { ...existing, createdNew: false };
  }

  const tabNames = Object.keys(SHEET_TABS) as TabName[];
  const created = await googleFetch<{
    spreadsheetId: string;
    spreadsheetUrl: string;
    sheets: SheetInfoItem[];
  }>('https://sheets.googleapis.com/v4/spreadsheets', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      properties: {
        title: SPREADSHEET_TITLE,
        locale: 'th_TH',
        timeZone: 'Asia/Bangkok',
      },
      sheets: tabNames.map((title) => ({
        properties: {
          title,
          gridProperties: { frozenRowCount: 1 },
        },
      })),
    }),
  });

  const spreadsheetId = created.spreadsheetId;

  try {
    await googleFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}`,
      accessToken,
      {
        method: 'PATCH',
        body: JSON.stringify({
          appProperties: {
            onionGarlicShopApp: 'v1',
          },
        }),
      }
    );
  } catch {
    // non-fatal
  }

  const now = new Date().toISOString();

  const formatRequests = created.sheets.map((s) => ({
    repeatCell: {
      range: {
        sheetId: s.properties.sheetId,
        startRowIndex: 0,
        endRowIndex: 1,
      },
      cell: {
        userEnteredFormat: {
          backgroundColor: { red: 0.11, green: 0.32, blue: 0.2 },
          textFormat: {
            foregroundColor: { red: 1, green: 1, blue: 1 },
            bold: true,
          },
        },
      },
      fields: 'userEnteredFormat(backgroundColor,textFormat)',
    },
  }));

  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ requests: formatRequests }),
    }
  );

  const valueUpdates: Array<{ range: string; values: unknown[][] }> = tabNames.map((tab) => {
    const cols = [...SHEET_TABS[tab]];
    cacheTabTitle(spreadsheetId, tab, tab);
    cacheTabHeaders(spreadsheetId, tab, cols);
    if (tab === 'Products') {
      return {
        range: quoteSheetRange(tab, 'A1'),
        values: [
          cols,
          ['prod_onion', 'P001', 'หอมหัวใหญ่', 10, 'true', now, now],
          ['prod_garlic', 'P002', 'กระเทียม', 10, 'true', now, now],
        ],
      };
    }
    if (tab === 'Settings') {
      return {
        range: quoteSheetRange(tab, 'A1'),
        values: [
          cols,
          ['ownerEmail', ownerEmail.toLowerCase().trim(), now],
          [
            'expenseCategories',
            JSON.stringify([
              'ค่าขนส่ง',
              'ค่าแรง',
              'ค่าน้ำมัน',
              'ค่าเช่า',
              'ค่าน้ำ/ไฟ',
              'วัสดุสิ้นเปลือง',
              'ซ่อมบำรุง',
              'อื่นๆ',
            ]),
            now,
          ],
          ['loadTypes', JSON.stringify(['ส่งลูกค้า']), now],
          [
            'claimReasons',
            JSON.stringify(['ช้ำ/เสียหาย', 'น้ำหนักขาด', 'คุณภาพไม่ตรง', 'อื่น ๆ']),
            now,
          ],
          ['sessionTimeoutMinutes', '480', now],
          ['costMethod', 'UNSPECIFIED', now],
          ['lastBackupDate', '', now],
          ['schemaVersion', '1', now],
        ],
      };
    }
    if (tab === 'AuditLog') {
      return {
        range: quoteSheetRange(tab, 'A1'),
        values: [
          cols,
          [
            `log_${crypto.randomUUID().slice(0, 8)}`,
            now,
            'INIT_SPREADSHEET',
            'System',
            spreadsheetId,
            'สร้าง Google Spreadsheet ใหม่และตั้งค่าหัวตารางอัตโนมัติ',
            ownerEmail,
            JSON.stringify({ tabs: tabNames.length }),
          ],
        ],
      };
    }
    return {
      range: quoteSheetRange(tab, 'A1'),
      values: [cols],
    };
  });

  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: valueUpdates,
      }),
    }
  );

  return {
    spreadsheetId,
    spreadsheetUrl:
      created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    createdNew: true,
  };
}

async function readAllSheetDataRaw(
  accessToken: string,
  spreadsheetId: string,
  spreadsheetUrl = ''
): Promise<{
  data: ShopData;
  ownerPasswordHash: string;
  sheetMetaMap: Map<TabName, number>;
  tabTitleMap: Map<TabName, string>;
}> {
  const meta = await googleFetch<{
    spreadsheetUrl?: string;
    properties?: { title?: string };
    sheets: SheetInfoItem[];
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=spreadsheetUrl,properties.title,sheets.properties(sheetId,title)`,
    accessToken
  );

  const allSheets = meta.sheets || [];
  const { tabToSheet, unmatchedSheets } = resolveSheetTabs(allSheets);
  const tabOrder = Array.from(tabToSheet.keys());
  const unmatchedToFetch = unmatchedSheets.slice(0, 10);

  const rangesToFetch: string[] = [
    ...tabOrder.map((tab) => quoteSheetRange(tabToSheet.get(tab)!.properties.title, 'A:ZZ')),
    ...unmatchedToFetch.map((s) => quoteSheetRange(s.properties.title, 'A:ZZ')),
  ];

  let valueRanges: Array<{ range?: string; values?: unknown[][] }> = [];
  if (rangesToFetch.length > 0) {
    const rangesParam = rangesToFetch.map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
    const valuesRes = await googleFetch<{
      valueRanges?: Array<{ range?: string; values?: unknown[][] }>;
    }>(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER&${rangesParam}`,
      accessToken
    );
    valueRanges = valuesRes.valueRanges || [];
  }

  tabOrder.forEach((tab, idx) => {
    const rawValues = valueRanges[idx]?.values || [];
    if (rawValues.length > 0) {
      let headerRow = rawValues[0] || [];
      for (let r = 0; r < Math.min(rawValues.length, 5); r++) {
        const mapped = mapHeadersToCanonicalFields(tab, rawValues[r] || []);
        const knownCount = mapped.filter((f) =>
          (SHEET_TABS[tab] as readonly string[]).includes(f)
        ).length;
        if (knownCount >= 2) {
          headerRow = rawValues[r] || [];
          break;
        }
      }
      cacheTabHeaders(spreadsheetId, tab, mapHeadersToCanonicalFields(tab, headerRow));
    }
  });

  const result = buildShopDataFromBatchGet({
    spreadsheetId,
    spreadsheetUrl: spreadsheetUrl || meta.spreadsheetUrl || '',
    spreadsheetTitle: meta.properties?.title || '',
    tabOrder,
    tabToSheet,
    unmatchedSheets: unmatchedToFetch,
    valueRanges,
  });

  for (const [t, title] of result.tabTitleMap.entries()) {
    cacheTabTitle(spreadsheetId, t, title);
  }

  return result;
}

function requireActiveDirectContext(): {
  token: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  email: string;
} {
  const token = getGoogleAccessToken();
  if (!token) {
    directSession = null;
    onDirectSessionExpired?.();
    throw new ApiError('ไม่พบสิทธิ์เชื่อมต่อ Google Sheets กรุณาเข้าสู่ระบบด้วย Google ใหม่', 401);
  }
  if (!directSession || Date.now() > directSession.expiresAt) {
    directSession = null;
    onDirectSessionExpired?.();
    throw new ApiError('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง', 401);
  }
  if (!activeSheet) {
    throw new ApiError('ยังไม่พบ Google Spreadsheet ที่เชื่อมต่อ', 400);
  }
  return {
    token,
    spreadsheetId: activeSheet.spreadsheetId,
    spreadsheetUrl: activeSheet.spreadsheetUrl,
    email: directSession.email,
  };
}

function isOwnerAllowed(email: string, sheetOwnerEmail?: string): boolean {
  if (!sheetOwnerEmail || !sheetOwnerEmail.trim()) return true;
  return email.toLowerCase().trim() === sheetOwnerEmail.trim().toLowerCase();
}

export const directSheetsApi = {
  syncDirectAuthContext(ctx: {
    email?: string;
    expiresAt?: number;
    spreadsheetId?: string;
    spreadsheetUrl?: string;
  }) {
    if (ctx.email && ctx.expiresAt) {
      directSession = { email: ctx.email, expiresAt: ctx.expiresAt };
    }
    if (ctx.spreadsheetId) {
      activeSheet = {
        spreadsheetId: ctx.spreadsheetId,
        spreadsheetUrl:
          ctx.spreadsheetUrl ||
          `https://docs.google.com/spreadsheets/d/${ctx.spreadsheetId}/edit`,
      };
    }
  },

  async loginWithGoogle(spreadsheetId?: string, googleAccessToken?: string | null) {
    const token = googleAccessToken || getGoogleAccessToken();
    if (!token) throw new ApiError('กรุณาอนุญาตการเชื่อมต่อ Google Sheets', 400);

    const identity = await resolveUserIdentity(token);
    const sheetInit = await withSheetLock(`init_${identity.email}`, () =>
      ensureSpreadsheetInitialized(token, identity.email, spreadsheetId)
    );

    const { data } = await readAllSheetDataRaw(
      token,
      sheetInit.spreadsheetId,
      sheetInit.spreadsheetUrl
    );

    if (!isOwnerAllowed(identity.email, data.settings.ownerEmail)) {
      throw new ApiError(
        `บัญชี ${identity.email} ไม่ใช่เจ้าของกิจการที่ลงทะเบียนไว้ (${data.settings.ownerEmail})`,
        403
      );
    }

    if (!data.settings.ownerEmail) {
      await upsertSettingValue(token, sheetInit.spreadsheetId, 'ownerEmail', identity.email);
    }

    activeSheet = {
      spreadsheetId: sheetInit.spreadsheetId,
      spreadsheetUrl: sheetInit.spreadsheetUrl,
    };

    const clampedMinutes = Math.max(
      15,
      Math.min(1440, Number(data.settings.sessionTimeoutMinutes) || 480)
    );
    const expiresAt = Date.now() + clampedMinutes * 60 * 1000;
    directSession = { email: identity.email, expiresAt };

    await appendAuditLog(token, sheetInit.spreadsheetId, {
      action: 'OWNER_LOGIN',
      entityType: 'Auth',
      entityId: identity.email,
      summary: 'เข้าสู่ระบบด้วยอีเมล Google สำเร็จ',
      actorEmail: identity.email,
      detailsJson: '{}',
    });

    return {
      sessionToken: `direct_${crypto.randomUUID()}`,
      expiresAt,
      email: identity.email,
      name: identity.name,
      picture: identity.picture,
      spreadsheetId: sheetInit.spreadsheetId,
      createdNewSpreadsheet: sheetInit.createdNew,
    };
  },

  async logout() {
    directSession = null;
    activeSheet = null;
    return { ok: true };
  },

  async verifySession() {
    if (!directSession || Date.now() > directSession.expiresAt) {
      directSession = null;
      throw new ApiError('เซสชันหมดอายุ', 401);
    }
    return { valid: true, email: directSession.email, expiresAt: directSession.expiresAt };
  },

  async connectSpreadsheet(spreadsheetId: string) {
    const { token, email } = requireActiveDirectContext();
    const targetIdInput = String(spreadsheetId || '').trim();
    if (!targetIdInput) {
      throw new ApiError('กรุณาระบุ Spreadsheet ID หรือลิงก์ Google Sheets', 400);
    }

    const init = await withSheetLock(`connect_${email}`, () =>
      ensureSpreadsheetInitialized(token, email, targetIdInput)
    );
    const { data } = await readAllSheetDataRaw(token, init.spreadsheetId, init.spreadsheetUrl);
    if (!isOwnerAllowed(email, data.settings.ownerEmail)) {
      throw new ApiError(
        `สเปรดชีตนี้ลงทะเบียนเจ้าของเป็น ${data.settings.ownerEmail} ไม่ตรงกับบัญชีของคุณ`,
        403
      );
    }

    activeSheet = { spreadsheetId: init.spreadsheetId, spreadsheetUrl: init.spreadsheetUrl };
    await appendAuditLog(token, init.spreadsheetId, {
      action: 'CONNECT_SPREADSHEET',
      entityType: 'System',
      entityId: init.spreadsheetId,
      summary: `เชื่อมต่อ Google Spreadsheet ID: ${init.spreadsheetId}`,
      actorEmail: email,
      detailsJson: JSON.stringify({ spreadsheetId: init.spreadsheetId }),
    });

    return {
      spreadsheetId: init.spreadsheetId,
      spreadsheetUrl: init.spreadsheetUrl,
    };
  },

  async getShopData(): Promise<ShopData> {
    const { token, spreadsheetId, spreadsheetUrl } = requireActiveDirectContext();
    const { data } = await readAllSheetDataRaw(token, spreadsheetId, spreadsheetUrl);
    return data;
  },

  // Products
  async createProduct(payload: Partial<Product>): Promise<Product> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const name = String(payload.name || '').trim();
    const code = String(payload.code || '').trim();
    const unitKg = Number(payload.unitKg ?? 10);
    const active = payload.active !== false;
    if (!name) throw new ApiError('กรุณาระบุชื่อสินค้า', 400);
    if (!Number.isFinite(unitKg) || unitKg <= 0) {
      throw new ApiError('น้ำหนักต่อหน่วยต้องมากกว่า 0', 400);
    }

    return withSheetLock(spreadsheetId, async () => {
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
      await appendRows(token, spreadsheetId, 'Products', [rowFromRecord('Products', { ...product })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Products',
        entityId: product.id,
        summary: `เพิ่มสินค้า ${product.name} (${product.unitKg} กก./หน่วย)`,
        actorEmail: email,
        detailsJson: JSON.stringify(product),
      });
      return product;
    });
  },

  async updateProduct(id: string, payload: Partial<Product>): Promise<Product> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.products.find((p) => p.id === id);
      if (!existing) throw new ApiError('ไม่พบข้อมูลสินค้า', 404);
      const unitKg = Number(payload.unitKg ?? existing.unitKg);
      const name = String(payload.name ?? existing.name).trim();
      if (!name || !Number.isFinite(unitKg) || unitKg <= 0) {
        throw new ApiError('ข้อมูลสินค้าไม่ถูกต้อง', 400);
      }
      const record: Product = {
        ...existing,
        code: String(payload.code ?? existing.code).trim(),
        name,
        unitKg: round3(unitKg),
        active: payload.active !== undefined ? Boolean(payload.active) : existing.active,
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Products', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Products',
        entityId: id,
        summary: `แก้ไขสินค้า ${record.name}`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteProduct(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const used =
        data.purchases.some((p) => p.productId === id) ||
        data.loads.some((l) => l.productId === id) ||
        data.bills.some((b) => b.productId === id) ||
        data.claims.some((c) => c.productId === id);
      if (used) {
        throw new ApiError('ไม่สามารถลบสินค้าที่มีประวัติธุรกรรมแล้วได้ กรุณาปิดใช้งานสินค้าแทน', 409);
      }
      const sheetId = sheetMetaMap.get('Products');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Products', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Products', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบสินค้า', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Products',
        entityId: id,
        summary: `ลบสินค้า ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Suppliers
  async createSupplier(payload: Partial<Supplier>): Promise<Supplier> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const name = String(payload.name || '').trim();
    if (!name) throw new ApiError('กรุณาระบุชื่อผู้ขาย (Supplier)', 400);
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const now = new Date().toISOString();
      const sup: Supplier = {
        id: makeId('sup'),
        code: String(payload.code || '').trim() || `S${String(data.suppliers.length + 1).padStart(3, '0')}`,
        name,
        phone: String(payload.phone || '').trim(),
        note: String(payload.note || '').trim(),
        createdAt: now,
        updatedAt: now,
      };
      await appendRows(token, spreadsheetId, 'Suppliers', [rowFromRecord('Suppliers', { ...sup })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Suppliers',
        entityId: sup.id,
        summary: `เพิ่มผู้ขาย ${sup.name}`,
        actorEmail: email,
        detailsJson: JSON.stringify(sup),
      });
      return sup;
    });
  },

  async updateSupplier(id: string, payload: Partial<Supplier>): Promise<Supplier> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.suppliers.find((s) => s.id === id);
      if (!existing) throw new ApiError('ไม่พบข้อมูลผู้ขาย', 404);
      const name = String(payload.name ?? existing.name).trim();
      if (!name) throw new ApiError('กรุณาระบุชื่อผู้ขาย', 400);
      const record: Supplier = {
        ...existing,
        code: String(payload.code ?? existing.code).trim(),
        name,
        phone: String(payload.phone ?? existing.phone).trim(),
        note: String(payload.note ?? existing.note).trim(),
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Suppliers', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Suppliers',
        entityId: id,
        summary: `แก้ไขผู้ขาย ${record.name}`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteSupplier(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const used =
        data.purchases.some((p) => p.supplierId === id) ||
        data.claims.some((c) => c.supplierId === id);
      if (used) {
        throw new ApiError('ไม่สามารถลบผู้ขายที่มีประวัติการซื้อหรือเคลมได้', 409);
      }
      const sheetId = sheetMetaMap.get('Suppliers');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Suppliers', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Suppliers', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบผู้ขาย', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Suppliers',
        entityId: id,
        summary: `ลบผู้ขาย ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Customers
  async createCustomer(payload: Partial<Customer>): Promise<Customer> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const name = String(payload.name || '').trim();
    if (!name) throw new ApiError('กรุณาระบุชื่อลูกค้า', 400);
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const now = new Date().toISOString();
      const cust: Customer = {
        id: makeId('cust'),
        code: String(payload.code || '').trim() || `C${String(data.customers.length + 1).padStart(3, '0')}`,
        name,
        phone: String(payload.phone || '').trim(),
        note: String(payload.note || '').trim(),
        createdAt: now,
        updatedAt: now,
      };
      await appendRows(token, spreadsheetId, 'Customers', [rowFromRecord('Customers', { ...cust })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Customers',
        entityId: cust.id,
        summary: `เพิ่มลูกค้า ${cust.name}`,
        actorEmail: email,
        detailsJson: JSON.stringify(cust),
      });
      return cust;
    });
  },

  async updateCustomer(id: string, payload: Partial<Customer>): Promise<Customer> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.customers.find((c) => c.id === id);
      if (!existing) throw new ApiError('ไม่พบข้อมูลลูกค้า', 404);
      const name = String(payload.name ?? existing.name).trim();
      if (!name) throw new ApiError('กรุณาระบุชื่อลูกค้า', 400);
      const record: Customer = {
        ...existing,
        code: String(payload.code ?? existing.code).trim(),
        name,
        phone: String(payload.phone ?? existing.phone).trim(),
        note: String(payload.note ?? existing.note).trim(),
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Customers', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Customers',
        entityId: id,
        summary: `แก้ไขลูกค้า ${record.name}`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteCustomer(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const used =
        data.loads.some((l) => l.customerId === id) ||
        data.bills.some((b) => b.customerId === id) ||
        data.collections.some((c) => c.customerId === id);
      if (used) {
        throw new ApiError('ไม่สามารถลบลูกค้าที่มีประวัติธุรกรรมได้', 409);
      }
      const sheetId = sheetMetaMap.get('Customers');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Customers', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Customers', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบลูกค้า', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Customers',
        entityId: id,
        summary: `ลบลูกค้า ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Purchases
  async createPurchase(payload: Partial<Purchase>): Promise<Purchase> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const date = normalizeDateISO(payload.date);
    const productId = String(payload.productId || '').trim();
    const supplierId = String(payload.supplierId || '').trim();
    const qty = Number(payload.qty);
    const unitKg = Number(payload.unitKg);
    const pricePerKg = Number(payload.pricePerKg);
    const note = String(payload.note || '').trim();

    if (!productId || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitKg) || unitKg <= 0) {
      throw new ApiError('กรุณาระบุสินค้า จำนวน และน้ำหนักต่อหน่วยให้ถูกต้อง', 400);
    }
    if (!Number.isFinite(pricePerKg) || pricePerKg < 0) {
      throw new ApiError('ราคาทุนต่อกิโลกรัมไม่ถูกต้อง', 400);
    }

    const totalKg = round3(qty * unitKg);
    const totalAmount = round2(totalKg * pricePerKg);

    return withSheetLock(spreadsheetId, async () => {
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
      await appendRows(token, spreadsheetId, 'Purchases', [rowFromRecord('Purchases', { ...record })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Purchases',
        entityId: record.id,
        summary: `บันทึกซื้อสินค้า ${totalKg} กก. (${totalAmount} บาท)`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async updatePurchase(id: string, payload: Partial<Purchase>): Promise<Purchase> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.purchases.find((p) => p.id === id);
      if (!existing) throw new ApiError('ไม่พบรายการซื้อ', 404);

      const qtyChanged = payload.qty !== undefined || payload.unitKg !== undefined;
      const priceChanged = payload.pricePerKg !== undefined;
      const qty = Number(payload.qty ?? existing.qty);
      const unitKg = Number(payload.unitKg ?? existing.unitKg);
      const pricePerKg = Number(payload.pricePerKg ?? existing.pricePerKg);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitKg) || unitKg <= 0) {
        throw new ApiError('จำนวนและน้ำหนักต่อหน่วยต้องมากกว่า 0', 400);
      }
      const totalKg = qtyChanged ? round3(qty * unitKg) : existing.totalKg;
      const totalAmount =
        qtyChanged || priceChanged ? round2(totalKg * pricePerKg) : existing.totalAmount;

      const record: Purchase = {
        ...existing,
        date: normalizeDateISO(payload.date ?? existing.date),
        productId: String(payload.productId ?? existing.productId),
        supplierId: String(payload.supplierId ?? existing.supplierId),
        qty: round3(qty),
        unitKg: round3(unitKg),
        totalKg,
        pricePerKg: round2(pricePerKg),
        totalAmount,
        note: String(payload.note ?? existing.note).trim(),
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Purchases', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Purchases',
        entityId: id,
        summary: `แก้ไขรายการซื้อ ${id} (${totalKg} กก.)`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deletePurchase(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const sheetId = sheetMetaMap.get('Purchases');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Purchases', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Purchases', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบรายการซื้อ', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Purchases',
        entityId: id,
        summary: `ลบรายการซื้อ ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Loads
  async createLoad(payload: Partial<Load>): Promise<Load> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const date = normalizeDateISO(payload.date);
    const loadType = String(payload.loadType || 'ส่งลูกค้า').trim();
    const productId = String(payload.productId || '').trim();
    const customerId = String(payload.customerId || '').trim();
    const totalKg = Number(payload.totalKg);
    const vehicle = String(payload.vehicle || '').trim();
    const note = String(payload.note || '').trim();

    if (!productId || !Number.isFinite(totalKg) || totalKg <= 0) {
      throw new ApiError('กรุณาระบุสินค้าและน้ำหนักขึ้นรถที่มากกว่า 0', 400);
    }

    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const available = getAvailableStockForProduct(productId, data.purchases, data.loads, data.claims);
      if (totalKg > available + 0.005) {
        throw new ApiError(
          `สต็อกคงเหลือไม่เพียงพอ (คงเหลือ ${available} กก. แต่ต้องการขึ้นรถ ${totalKg} กก.)`,
          400
        );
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
      await appendRows(token, spreadsheetId, 'Loads', [rowFromRecord('Loads', { ...record })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Loads',
        entityId: record.id,
        summary: `ขึ้นรถ (${loadType}) ${record.totalKg} กก.`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async updateLoad(id: string, payload: Partial<Load>): Promise<Load> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.loads.find((l) => l.id === id);
      if (!existing) throw new ApiError('ไม่พบรายการขึ้นรถ', 404);

      const productId = String(payload.productId ?? existing.productId);
      const totalKg = Number(payload.totalKg ?? existing.totalKg);
      if (!Number.isFinite(totalKg) || totalKg <= 0) {
        throw new ApiError('น้ำหนักขึ้นรถต้องมากกว่า 0', 400);
      }

      const available = getAvailableStockForProduct(
        productId,
        data.purchases,
        data.loads,
        data.claims,
        id
      );
      if (totalKg > available + 0.005) {
        throw new ApiError(`สต็อกคงเหลือไม่เพียงพอ (คงเหลือ ${available} กก.)`, 400);
      }

      const record: Load = {
        ...existing,
        date: normalizeDateISO(payload.date ?? existing.date),
        loadType: String(payload.loadType ?? existing.loadType).trim(),
        productId,
        customerId: String(payload.customerId ?? existing.customerId).trim(),
        totalKg: round3(totalKg),
        vehicle: String(payload.vehicle ?? existing.vehicle).trim(),
        note: String(payload.note ?? existing.note).trim(),
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Loads', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Loads',
        entityId: id,
        summary: `แก้ไขรายการขึ้นรถ ${id} (${record.totalKg} กก.)`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteLoad(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const hasBills = data.bills.some((b) => b.loadId === id);
      if (hasBills) {
        throw new ApiError('ไม่สามารถลบรายการขึ้นรถที่มีการตัดบิลแล้ว กรุณาลบบิลที่เกี่ยวข้องก่อน', 409);
      }
      const sheetId = sheetMetaMap.get('Loads');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Loads', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Loads', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบรายการขึ้นรถ', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Loads',
        entityId: id,
        summary: `ลบรายการขึ้นรถ ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Bills
  async createBill(payload: Partial<Bill> & { confirmOverLoad?: boolean }): Promise<Bill> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const billNo = String(payload.billNo || '').trim();
    const date = normalizeDateISO(payload.date);
    const loadId = String(payload.loadId || '').trim();
    const productId = String(payload.productId || '').trim();
    const customerId = String(payload.customerId || '').trim();
    const weightKgRaw = payload.weightKg == null ? 0 : Number(payload.weightKg);
    const pricePerKgRaw = payload.pricePerKg == null ? 0 : Number(payload.pricePerKg);
    const explicitTotalRaw = payload.totalAmount == null ? NaN : Number(payload.totalAmount);
    const isLegacy = Boolean(payload.legacy) || !loadId;
    const note = String(payload.note || '').trim();
    const confirmOverLoad = Boolean(payload.confirmOverLoad);

    if (isLegacy && !loadId) {
      const finalTotal = Number.isFinite(explicitTotalRaw)
        ? round2(explicitTotalRaw)
        : round2(weightKgRaw * pricePerKgRaw);
      if (!billNo || !Number.isFinite(weightKgRaw) || weightKgRaw < 0 || !Number.isFinite(finalTotal) || finalTotal <= 0) {
        throw new ApiError('กรุณาระบุเลขที่บิลและยอดบิลค้าง (มากกว่า 0) ให้ถูกต้อง', 400);
      }
    } else {
      if (!billNo || !productId || !Number.isFinite(weightKgRaw) || weightKgRaw <= 0) {
        throw new ApiError('กรุณาระบุเลขที่บิล สินค้า และน้ำหนักให้ถูกต้อง', 400);
      }
      if (!Number.isFinite(pricePerKgRaw) || pricePerKgRaw < 0) {
        throw new ApiError('ราคาขายต่อกิโลกรัมไม่ถูกต้อง', 400);
      }
    }

    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      if (loadId) {
        const load = data.loads.find((l) => l.id === loadId);
        if (!load) throw new ApiError('ไม่พบรายการขึ้นรถที่อ้างอิง', 404);
        const billedSoFar = data.bills
          .filter((b) => b.loadId === loadId)
          .reduce((s, b) => s + Number(b.weightKg || 0), 0);
        const remaining = round3(load.totalKg - billedSoFar);
        if (weightKgRaw > remaining + 0.005 && !confirmOverLoad) {
          throw new ApiError(
            `น้ำหนักตัดบิล (${weightKgRaw} กก.) เกินน้ำหนักขึ้นรถคงเหลือ (${remaining} กก.)`,
            409,
            true
          );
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
      await appendRows(token, spreadsheetId, 'Bills', [rowFromRecord('Bills', { ...record })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Bills',
        entityId: record.id,
        summary: `${record.legacy ? 'คีย์บิลค้างเก่า' : 'ตัดบิล'}เลขที่ ${record.billNo} (${record.totalAmount} บาท)`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async updateBill(id: string, payload: Partial<Bill>): Promise<Bill> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.bills.find((b) => b.id === id);
      if (!existing) throw new ApiError('ไม่พบบิล', 404);

      const loadId = String(payload.loadId ?? existing.loadId).trim();
      const isLegacy = Boolean(payload.legacy ?? existing.legacy) || !loadId;
      const billNo = String(payload.billNo ?? existing.billNo).trim();
      const weightKg = Number(payload.weightKg ?? existing.weightKg);
      const pricePerKg = Number(payload.pricePerKg ?? existing.pricePerKg);
      const explicitTotal = payload.totalAmount == null ? NaN : Number(payload.totalAmount);

      let totalAmount = round2(weightKg * pricePerKg);
      if (isLegacy && !loadId) {
        totalAmount = Number.isFinite(explicitTotal) ? round2(explicitTotal) : existing.totalAmount;
        if (!billNo || !Number.isFinite(weightKg) || weightKg < 0 || !Number.isFinite(totalAmount) || totalAmount <= 0) {
          throw new ApiError('กรุณาระบุเลขที่บิลและยอดบิลค้างให้ถูกต้อง', 400);
        }
      } else {
        if (!billNo || !Number.isFinite(weightKg) || weightKg <= 0 || !Number.isFinite(pricePerKg) || pricePerKg < 0) {
          throw new ApiError('น้ำหนักและราคาขายไม่ถูกต้อง', 400);
        }
        totalAmount = round2(weightKg * pricePerKg);
      }

      const record: Bill = {
        ...existing,
        billNo,
        date: normalizeDateISO(payload.date ?? existing.date),
        loadId,
        productId: String(payload.productId ?? existing.productId).trim(),
        customerId: String(payload.customerId ?? existing.customerId).trim(),
        weightKg: round3(weightKg),
        pricePerKg: round2(isLegacy && !loadId ? 0 : pricePerKg),
        totalAmount,
        note: String(payload.note ?? existing.note).trim(),
        legacy: isLegacy,
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Bills', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Bills',
        entityId: id,
        summary: `แก้ไขบิลเลขที่ ${record.billNo}`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteBill(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data, sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const hasCols = data.collections.some((c) => c.billId === id);
      if (hasCols) {
        throw new ApiError(
          'ไม่สามารถลบบิลที่มีประวัติการเก็บเงินเชื่อมอยู่ได้ กรุณาลบรายการเก็บเงินที่เกี่ยวข้องก่อน',
          409
        );
      }
      const sheetId = sheetMetaMap.get('Bills');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Bills', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Bills', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบบิล', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Bills',
        entityId: id,
        summary: `ลบบิล ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Collections
  async createCollection(
    payload: Partial<Collection> & { useFifoGroup?: boolean; confirmOverpay?: boolean }
  ): Promise<Collection[]> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const date = normalizeDateISO(payload.date);
    const billId = String(payload.billId || '').trim();
    const billNo = String(payload.billNo || '').trim();
    const billDate = payload.billDate ? normalizeDateISO(payload.billDate) : '';
    const customerId = String(payload.customerId || '').trim();
    const productId = String(payload.productId || '').trim();
    const amount = Number(payload.amount);
    const method = (['สด', 'โอน', 'เช็ค'].includes(String(payload.method))
      ? String(payload.method)
      : 'สด') as CollectionMethod;
    const status = (payload.status === 'ค้างเก็บ' ? 'ค้างเก็บ' : 'เก็บแล้ว') as CollectionStatus;
    const note = String(payload.note || '').trim();
    const useFifoGroup = Boolean(payload.useFifoGroup);
    const confirmOverpay = Boolean(payload.confirmOverpay);

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ApiError('จำนวนเงินต้องมากกว่า 0', 400);
    }

    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const billsWithCol = computeBillsWithCollections(data.bills, data.collections);
      const now = new Date().toISOString();
      const createdRecords: Collection[] = [];

      if (useFifoGroup && billNo && billDate) {
        const groupBills = billsWithCol
          .filter((b) => b.billNo === billNo && b.date === billDate)
          .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));

        if (groupBills.length === 0) {
          throw new ApiError('ไม่พบรายการบิลในกลุ่มที่ระบุ', 404);
        }

        const totalOutstanding = round2(
          groupBills.reduce((s, b) => s + Math.max(0, b.outstandingAmount), 0)
        );
        if (status === 'เก็บแล้ว' && amount > totalOutstanding + 0.01 && !confirmOverpay) {
          throw new ApiError(
            `ยอดเก็บเงิน (${amount} บาท) สูงกว่ายอดค้างของกลุ่มบิล (${totalOutstanding} บาท)`,
            409,
            true
          );
        }

        let remaining = round2(amount);
        for (let i = 0; i < groupBills.length && remaining > 0.005; i++) {
          const b = groupBills[i];
          const room = Math.max(0, b.outstandingAmount);
          const isLast = i === groupBills.length - 1;
          const alloc = isLast ? remaining : Math.min(remaining, room);
          if (alloc <= 0.005) continue;

          createdRecords.push({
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
          });
          remaining = round2(remaining - alloc);
        }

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
        if (billId) {
          const targetBill = billsWithCol.find((b) => b.id === billId);
          if (!targetBill) throw new ApiError('ไม่พบรายการบิลที่เลือก', 404);
          if (
            status === 'เก็บแล้ว' &&
            amount > Math.max(0, targetBill.outstandingAmount) + 0.01 &&
            !confirmOverpay
          ) {
            throw new ApiError(
              `ยอดเก็บเงิน (${amount} บาท) สูงกว่ายอดค้างของบิล (${Math.max(0, targetBill.outstandingAmount)} บาท)`,
              409,
              true
            );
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
        createdRecords.map((r) => rowFromRecord('Collections', { ...r }))
      );
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Collections',
        entityId: createdRecords.map((r) => r.id).join(','),
        summary: `บันทึกเก็บเงินบิล ${billNo || billId} จำนวน ${round2(amount)} บาท (${status}/${method})`,
        actorEmail: email,
        detailsJson: JSON.stringify(createdRecords),
      });
      return createdRecords;
    });
  },

  async updateCollection(id: string, payload: Partial<Collection>): Promise<Collection> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.collections.find((c) => c.id === id);
      if (!existing) throw new ApiError('ไม่พบรายการเก็บเงิน', 404);

      const amount = Number(payload.amount ?? existing.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new ApiError('จำนวนเงินต้องมากกว่า 0', 400);
      }

      const record: Collection = {
        ...existing,
        date: normalizeDateISO(payload.date ?? existing.date),
        billId: String(payload.billId ?? existing.billId),
        billNo: String(payload.billNo ?? existing.billNo),
        billDate: payload.billDate ? normalizeDateISO(payload.billDate) : existing.billDate,
        customerId: String(payload.customerId ?? existing.customerId),
        productId: String(payload.productId ?? existing.productId),
        amount: round2(amount),
        method: (['สด', 'โอน', 'เช็ค'].includes(String(payload.method))
          ? String(payload.method)
          : existing.method) as CollectionMethod,
        status: (payload.status === 'ค้างเก็บ'
          ? 'ค้างเก็บ'
          : payload.status === 'เก็บแล้ว'
            ? 'เก็บแล้ว'
            : existing.status) as CollectionStatus,
        note: String(payload.note ?? existing.note).trim(),
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Collections', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Collections',
        entityId: id,
        summary: `แก้ไขการเก็บเงิน ${id} (${record.amount} บาท - ${record.status})`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteCollection(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const sheetId = sheetMetaMap.get('Collections');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Collections', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Collections', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบรายการเก็บเงิน', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Collections',
        entityId: id,
        summary: `ลบรายการเก็บเงิน ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Claims
  async createClaim(payload: Partial<Claim>): Promise<Claim> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const date = normalizeDateISO(payload.date);
    const productId = String(payload.productId || '').trim();
    const supplierId = String(payload.supplierId || '').trim();
    const weightKg = Number(payload.weightKg);
    const reason = String(payload.reason || 'ช้ำ/เสียหาย').trim();
    const claimAmount = Number(payload.claimAmount ?? 0);
    const status = (['รอดำเนินการ', 'ชดเชยแล้ว', 'ไม่อนุมัติ'].includes(String(payload.status))
      ? String(payload.status)
      : 'รอดำเนินการ') as ClaimStatus;
    const deductStock = Boolean(payload.deductStock);
    const note = String(payload.note || '').trim();

    if (!productId || !Number.isFinite(weightKg) || weightKg <= 0) {
      throw new ApiError('กรุณาระบุสินค้าและน้ำหนักเคลมที่มากกว่า 0', 400);
    }

    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      if (deductStock) {
        const available = getAvailableStockForProduct(productId, data.purchases, data.loads, data.claims);
        if (weightKg > available + 0.005) {
          throw new ApiError(
            `สต็อกคงเหลือไม่เพียงพอสำหรับการตัดสต็อกเคลม (คงเหลือ ${available} กก.)`,
            400
          );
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
      await appendRows(token, spreadsheetId, 'Claims', [rowFromRecord('Claims', { ...record })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Claims',
        entityId: record.id,
        summary: `บันทึกเคลม ${record.weightKg} กก. (${deductStock ? 'ตัดสต็อก' : 'ไม่ตัดสต็อก'})`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async updateClaim(id: string, payload: Partial<Claim>): Promise<Claim> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.claims.find((c) => c.id === id);
      if (!existing) throw new ApiError('ไม่พบรายการเคลม', 404);

      const weightKg = Number(payload.weightKg ?? existing.weightKg);
      if (!Number.isFinite(weightKg) || weightKg <= 0) {
        throw new ApiError('น้ำหนักเคลมต้องมากกว่า 0', 400);
      }
      const record: Claim = {
        ...existing,
        date: normalizeDateISO(payload.date ?? existing.date),
        productId: String(payload.productId ?? existing.productId),
        supplierId: String(payload.supplierId ?? existing.supplierId),
        weightKg: round3(weightKg),
        reason: String(payload.reason ?? existing.reason).trim(),
        claimAmount: round2(Number(payload.claimAmount ?? existing.claimAmount)),
        status: (['รอดำเนินการ', 'ชดเชยแล้ว', 'ไม่อนุมัติ'].includes(String(payload.status))
          ? String(payload.status)
          : existing.status) as ClaimStatus,
        deductStock:
          payload.deductStock !== undefined ? Boolean(payload.deductStock) : existing.deductStock,
        note: String(payload.note ?? existing.note).trim(),
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Claims', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Claims',
        entityId: id,
        summary: `แก้ไขเคลม ${id} (${record.status})`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteClaim(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const sheetId = sheetMetaMap.get('Claims');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Claims', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Claims', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบรายการเคลม', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Claims',
        entityId: id,
        summary: `ลบรายการเคลม ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Expenses
  async createExpense(payload: Partial<Expense>): Promise<Expense> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    const date = normalizeDateISO(payload.date);
    const category = String(payload.category || 'อื่นๆ').trim();
    const amount = Number(payload.amount);
    const description = String(payload.description || '').trim();
    const note = String(payload.note || '').trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ApiError('จำนวนเงินค่าใช้จ่ายต้องมากกว่า 0', 400);
    }

    return withSheetLock(spreadsheetId, async () => {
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
      await appendRows(token, spreadsheetId, 'Expenses', [rowFromRecord('Expenses', { ...record })]);
      await appendAuditLog(token, spreadsheetId, {
        action: 'CREATE',
        entityType: 'Expenses',
        entityId: record.id,
        summary: `บันทึกค่าใช้จ่าย ${category} ${record.amount} บาท`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async updateExpense(id: string, payload: Partial<Expense>): Promise<Expense> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { data } = await readAllSheetDataRaw(token, spreadsheetId);
      const existing = data.expenses.find((e) => e.id === id);
      if (!existing) throw new ApiError('ไม่พบรายการค่าใช้จ่าย', 404);

      const amount = Number(payload.amount ?? existing.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new ApiError('จำนวนเงินค่าใช้จ่ายต้องมากกว่า 0', 400);
      }
      const record: Expense = {
        ...existing,
        date: normalizeDateISO(payload.date ?? existing.date),
        category: String(payload.category ?? existing.category).trim(),
        amount: round2(amount),
        description: String(payload.description ?? existing.description).trim(),
        note: String(payload.note ?? existing.note).trim(),
        updatedAt: new Date().toISOString(),
      };
      await updateRowById(token, spreadsheetId, 'Expenses', id, { ...record });
      await appendAuditLog(token, spreadsheetId, {
        action: 'UPDATE',
        entityType: 'Expenses',
        entityId: id,
        summary: `แก้ไขค่าใช้จ่าย ${id} (${record.amount} บาท)`,
        actorEmail: email,
        detailsJson: JSON.stringify(record),
      });
      return record;
    });
  },

  async deleteExpense(id: string): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    return withSheetLock(spreadsheetId, async () => {
      const { sheetMetaMap } = await readAllSheetDataRaw(token, spreadsheetId);
      const sheetId = sheetMetaMap.get('Expenses');
      if (sheetId === undefined) throw new ApiError('ไม่พบแท็บ Expenses', 500);
      const deleted = await deleteRowById(token, spreadsheetId, 'Expenses', sheetId, id);
      if (!deleted) throw new ApiError('ไม่พบรายการค่าใช้จ่าย', 404);
      await appendAuditLog(token, spreadsheetId, {
        action: 'DELETE',
        entityType: 'Expenses',
        entityId: id,
        summary: `ลบรายการค่าใช้จ่าย ${id}`,
        actorEmail: email,
        detailsJson: '{}',
      });
      return { ok: true };
    });
  },

  // Settings
  async updateSettings(updates: Partial<ShopSettings>): Promise<{ ok: boolean }> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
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
        actorEmail: email,
        detailsJson: JSON.stringify(updates),
      });
    });
    return { ok: true };
  },

  // Import Legacy JSON
  async importLegacyJson(
    rawPayload: unknown,
    duplicatePolicy: DuplicatePolicy
  ): Promise<LegacyImportResult> {
    const { token, spreadsheetId, email } = requireActiveDirectContext();
    if (!rawPayload || typeof rawPayload !== 'object') {
      throw new ApiError('รูปแบบไฟล์ JSON ไม่ถูกต้อง', 400);
    }

    const pObj = rawPayload as Record<string, unknown>;
    const src = (pObj.data && typeof pObj.data === 'object' ? pObj.data : pObj) as Record<
      string,
      unknown
    >;

    return withSheetLock(spreadsheetId, async (): Promise<LegacyImportResult> => {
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
            toAppend.push(rowFromRecord(tab, { ...mapped }));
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
          const unitKg = Number(r.unitKg ?? 10);
          const totalKg = Number(r.totalKg ?? qty * unitKg);
          const pricePerKg = Number(r.pricePerKg ?? 0);
          const totalAmount = Number(r.totalAmount ?? totalKg * pricePerKg);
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
            totalKg: Number(r.totalKg ?? 0),
            vehicle: String(r.vehicle || ''),
            note: String(r.note || ''),
            createdAt: String(r.createdAt || now),
            updatedAt: String(r.updatedAt || now),
          };
        });

        await processEntity<Bill>('Bills', src.bills, (r, i) => {
          const id = String(r.id || '').trim() || `legacy_bill_${i + 1}`;
          const loadId = String(r.loadId || '').trim();
          const weightKg = Number(r.weightKg ?? 0);
          const pricePerKg = Number(r.pricePerKg ?? 0);
          const totalAmount = Number(r.totalAmount ?? weightKg * pricePerKg);
          const billNo = String(r.billNo || `L-${i + 1}`);
          const legacy = r.legacy === true || String(r.legacy) === 'true' || !loadId;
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
          const status = (String(r.status) === 'ค้างเก็บ' ? 'ค้างเก็บ' : 'เก็บแล้ว') as CollectionStatus;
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
        actorEmail: email,
        detailsJson: JSON.stringify(summary),
      });

      return summary;
    });
  },
};
