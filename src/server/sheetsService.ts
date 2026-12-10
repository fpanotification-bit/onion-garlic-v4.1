import crypto from 'node:crypto';
import type { AuditLogEntry, ShopData, ShopUserRecord } from '../types/shop.ts';
import { DEFAULT_SPREADSHEET_ID } from '../config/spreadsheetConfig.ts';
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
} from '../utils/sheetsParser.ts';

export { SHEET_TABS, type TabName };

const SPREADSHEET_TITLE = 'หอม & กระเทียม - ฐานข้อมูลร้าน';

// Simple async mutex lock per spreadsheetId (equivalent to GAS LockService)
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

export async function withSheetLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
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
      msg = 'สิทธิ์เชื่อมต่อ Google Sheets หมดอายุ กรุณาเข้าสู่ระบบด้วย Google ใหม่';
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
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return (await res.json()) as T;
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

export async function findAppSpreadsheet(accessToken: string): Promise<{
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

export function parseSpreadsheetId(input: string | undefined): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const urlMatch = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(raw);
  if (urlMatch) return urlMatch[1];
  return raw.replace(/[^a-zA-Z0-9-_]/g, '');
}

export async function ensureSpreadsheetInitialized(
  accessToken: string,
  ownerEmail: string,
  preferredSpreadsheetId?: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string; createdNew: boolean }> {
  const explicitId = parseSpreadsheetId(
    preferredSpreadsheetId || process.env.SPREADSHEET_ID || DEFAULT_SPREADSHEET_ID
  );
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

  // Create brand new Google Spreadsheet with all 11 tabs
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
    // non-fatal if Drive metadata patch fails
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

export async function readAllSheetDataRaw(
  accessToken: string,
  spreadsheetId: string,
  spreadsheetUrl = ''
): Promise<{
  data: ShopData;
  ownerPasswordHash: string;
  shopUsers: ShopUserRecord[];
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

  // Cache detected headers per tab for header-aware writes
  tabOrder.forEach((tab, idx) => {
    const rawValues = valueRanges[idx]?.values || [];
    if (rawValues.length > 0) {
      // Locate header row (first non-empty row up to row 5)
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

export function rowFromRecord(
  tab: TabName,
  record: Record<string, unknown>,
  spreadsheetId?: string
): unknown[] {
  const cachedHeaders = spreadsheetId ? tabHeadersCache.get(spreadsheetId)?.get(tab) : undefined;
  return rowFromRecordForHeaders(tab, cachedHeaders, record);
}

export async function appendRows(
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

export async function upsertSettingValue(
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

export async function updateRowById(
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

export async function deleteRowById(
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

export async function appendAuditLog(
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
