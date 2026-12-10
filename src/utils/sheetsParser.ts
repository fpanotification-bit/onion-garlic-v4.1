import type {
  AuditLogEntry,
  Bill,
  Claim,
  ClaimStatus,
  Collection,
  CollectionMethod,
  CollectionStatus,
  CostMethod,
  Customer,
  Expense,
  Load,
  Product,
  Purchase,
  SheetTabDiagnostic,
  ShopData,
  ShopSettings,
  ShopUserRecord,
  ShopUserSummary,
  Supplier,
} from '../types/shop.ts';
import { normalizeDateISO, tryParseDateISO } from './calculations.ts';

export const SHEET_TABS = {
  Products: ['id', 'code', 'name', 'unitKg', 'active', 'createdAt', 'updatedAt'],
  Suppliers: ['id', 'code', 'name', 'phone', 'note', 'createdAt', 'updatedAt'],
  Customers: ['id', 'code', 'name', 'phone', 'note', 'createdAt', 'updatedAt'],
  Purchases: [
    'id',
    'date',
    'productId',
    'supplierId',
    'qty',
    'unitKg',
    'totalKg',
    'pricePerKg',
    'totalAmount',
    'note',
    'createdAt',
    'updatedAt',
  ],
  Loads: [
    'id',
    'date',
    'loadType',
    'productId',
    'customerId',
    'totalKg',
    'vehicle',
    'note',
    'createdAt',
    'updatedAt',
  ],
  Bills: [
    'id',
    'billNo',
    'date',
    'loadId',
    'productId',
    'customerId',
    'weightKg',
    'pricePerKg',
    'totalAmount',
    'note',
    'legacy',
    'createdAt',
    'updatedAt',
  ],
  Collections: [
    'id',
    'date',
    'billId',
    'billNo',
    'billDate',
    'customerId',
    'productId',
    'amount',
    'method',
    'status',
    'note',
    'createdAt',
    'updatedAt',
  ],
  Claims: [
    'id',
    'date',
    'productId',
    'supplierId',
    'weightKg',
    'reason',
    'claimAmount',
    'status',
    'deductStock',
    'note',
    'createdAt',
    'updatedAt',
  ],
  Expenses: ['id', 'date', 'category', 'amount', 'description', 'note', 'createdAt', 'updatedAt'],
  Settings: ['key', 'value', 'updatedAt'],
  AuditLog: ['id', 'timestamp', 'action', 'entityType', 'entityId', 'summary', 'actorEmail', 'detailsJson'],
} as const;

export type TabName = keyof typeof SHEET_TABS;

export interface SheetInfoItem {
  properties: {
    sheetId: number;
    title: string;
  };
}

const TAB_ALIASES: Record<TabName, string[]> = {
  Products: ['products', 'product', 'สินค้า', 'ข้อมูลสินค้า', 'รายการสินค้า'],
  Suppliers: ['suppliers', 'supplier', 'ผู้ขาย', 'ซัพพลายเออร์', 'ร้านค้าส่ง'],
  Customers: ['customers', 'customer', 'ลูกค้า', 'รายชื่อลูกค้า'],
  Purchases: ['purchases', 'purchase', 'ซื้อ', 'บันทึกซื้อ', 'รับเข้า', 'ซื้อเข้า', 'รายการซื้อ'],
  Loads: ['loads', 'load', 'ขึ้นรถ', 'ส่งสินค้า', 'จ่ายออก', 'รายการขึ้นรถ'],
  Bills: ['bills', 'bill', 'sales', 'sale', 'บิล', 'ตัดบิล', 'ขาย', 'รายการขาย', 'บันทึกขาย', 'รายรับ'],
  Collections: ['collections', 'collection', 'collect', 'payments', 'payment', 'เก็บเงิน', 'รับเงิน'],
  Claims: ['claims', 'claim', 'เคลม', 'เคลมของเสีย', 'ของเสีย'],
  Expenses: ['expenses', 'expense', 'ค่าใช้จ่าย', 'ค่าใช้จ่ายอื่นๆ', 'รายจ่าย'],
  Settings: ['settings', 'setting', 'config', 'ตั้งค่า'],
  AuditLog: ['auditlog', 'auditlogs', 'audit_log', 'logs', 'log', 'ประวัติการใช้งาน'],
};

export const HEADER_ALIASES: Record<TabName, Record<string, string>> = {
  Products: {
    id: 'id',
    code: 'code',
    รหัส: 'code',
    รหัสสินค้า: 'code',
    name: 'name',
    ชื่อ: 'name',
    ชื่อสินค้า: 'name',
    สินค้า: 'name',
    unitkg: 'unitKg',
    unit_kg: 'unitKg',
    unit: 'unitKg',
    kg: 'unitKg',
    'กก.ต่อหน่วย': 'unitKg',
    'กก./หน่วย': 'unitKg',
    น้ำหนักต่อหน่วย: 'unitKg',
    active: 'active',
    ใช้งาน: 'active',
    สถานะ: 'active',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Suppliers: {
    id: 'id',
    code: 'code',
    รหัส: 'code',
    name: 'name',
    ชื่อ: 'name',
    ชื่อผู้ขาย: 'name',
    supplier: 'name',
    phone: 'phone',
    โทร: 'phone',
    เบอร์โทร: 'phone',
    note: 'note',
    หมายเหตุ: 'note',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Customers: {
    id: 'id',
    code: 'code',
    รหัส: 'code',
    name: 'name',
    ชื่อ: 'name',
    ชื่อลูกค้า: 'name',
    customer: 'name',
    phone: 'phone',
    โทร: 'phone',
    เบอร์โทร: 'phone',
    note: 'note',
    หมายเหตุ: 'note',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Purchases: {
    id: 'id',
    date: 'date',
    วันที่: 'date',
    productid: 'productId',
    product_id: 'productId',
    product: 'productId',
    สินค้า: 'productId',
    supplierid: 'supplierId',
    supplier_id: 'supplierId',
    supplier: 'supplierId',
    ผู้ขาย: 'supplierId',
    ซัพพลายเออร์: 'supplierId',
    qty: 'qty',
    จำนวน: 'qty',
    จำนวนหน่วย: 'qty',
    unitkg: 'unitKg',
    unit_kg: 'unitKg',
    unit: 'unitKg',
    หน่วย: 'unitKg',
    'กก./หน่วย': 'unitKg',
    totalkg: 'totalKg',
    total_kg: 'totalKg',
    kg: 'totalKg',
    weightkg: 'totalKg',
    น้ำหนัก: 'totalKg',
    'กก.': 'totalKg',
    'รวม กก.': 'totalKg',
    priceperkg: 'pricePerKg',
    price_per_kg: 'pricePerKg',
    pricekg: 'pricePerKg',
    price: 'pricePerKg',
    costperkg: 'pricePerKg',
    'ต้นทุน/กก.': 'pricePerKg',
    'ราคา/กก.': 'pricePerKg',
    totalamount: 'totalAmount',
    total_amount: 'totalAmount',
    total: 'totalAmount',
    amount: 'totalAmount',
    ยอดรวม: 'totalAmount',
    เป็นเงิน: 'totalAmount',
    note: 'note',
    หมายเหตุ: 'note',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Loads: {
    id: 'id',
    date: 'date',
    วันที่: 'date',
    วันที่ขึ้นรถ: 'date',
    loadtype: 'loadType',
    load_type: 'loadType',
    type: 'loadType',
    ประเภท: 'loadType',
    productid: 'productId',
    product_id: 'productId',
    product: 'productId',
    สินค้า: 'productId',
    customerid: 'customerId',
    customer_id: 'customerId',
    customer: 'customerId',
    ลูกค้า: 'customerId',
    totalkg: 'totalKg',
    total_kg: 'totalKg',
    kg: 'totalKg',
    weightkg: 'totalKg',
    น้ำหนัก: 'totalKg',
    'ขึ้นรถ กก.': 'totalKg',
    'กก.': 'totalKg',
    vehicle: 'vehicle',
    ทะเบียนรถ: 'vehicle',
    รถ: 'vehicle',
    note: 'note',
    หมายเหตุ: 'note',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Bills: {
    id: 'id',
    billno: 'billNo',
    bill_no: 'billNo',
    no: 'billNo',
    เลขที่บิล: 'billNo',
    เลขบิล: 'billNo',
    date: 'date',
    วันที่: 'date',
    วันที่บิล: 'date',
    loadid: 'loadId',
    load_id: 'loadId',
    อ้างอิงขึ้นรถ: 'loadId',
    productid: 'productId',
    product_id: 'productId',
    product: 'productId',
    สินค้า: 'productId',
    customerid: 'customerId',
    customer_id: 'customerId',
    customer: 'customerId',
    ลูกค้า: 'customerId',
    weightkg: 'weightKg',
    weight_kg: 'weightKg',
    kg: 'weightKg',
    totalkg: 'weightKg',
    น้ำหนัก: 'weightKg',
    'กก.': 'weightKg',
    priceperkg: 'pricePerKg',
    price_per_kg: 'pricePerKg',
    pricekg: 'pricePerKg',
    price: 'pricePerKg',
    'ราคา/กก.': 'pricePerKg',
    'ราคาขาย/กก.': 'pricePerKg',
    totalamount: 'totalAmount',
    total_amount: 'totalAmount',
    total: 'totalAmount',
    amount: 'totalAmount',
    ยอดบิล: 'totalAmount',
    ยอดรวม: 'totalAmount',
    ยอด: 'totalAmount',
    note: 'note',
    หมายเหตุ: 'note',
    legacy: 'legacy',
    บิลเก่า: 'legacy',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Collections: {
    id: 'id',
    date: 'date',
    วันที่: 'date',
    วันที่เก็บ: 'date',
    billid: 'billId',
    bill_id: 'billId',
    billno: 'billNo',
    bill_no: 'billNo',
    เลขที่บิล: 'billNo',
    billdate: 'billDate',
    bill_date: 'billDate',
    วันที่บิล: 'billDate',
    customerid: 'customerId',
    customer_id: 'customerId',
    customer: 'customerId',
    ลูกค้า: 'customerId',
    productid: 'productId',
    product_id: 'productId',
    product: 'productId',
    สินค้า: 'productId',
    amount: 'amount',
    total: 'amount',
    จำนวนเงิน: 'amount',
    ยอด: 'amount',
    method: 'method',
    วิธี: 'method',
    วิธีรับเงิน: 'method',
    status: 'status',
    สถานะ: 'status',
    note: 'note',
    หมายเหตุ: 'note',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Claims: {
    id: 'id',
    date: 'date',
    วันที่: 'date',
    productid: 'productId',
    product_id: 'productId',
    product: 'productId',
    สินค้า: 'productId',
    supplierid: 'supplierId',
    supplier_id: 'supplierId',
    supplier: 'supplierId',
    ผู้ขาย: 'supplierId',
    weightkg: 'weightKg',
    weight_kg: 'weightKg',
    kg: 'weightKg',
    totalkg: 'weightKg',
    น้ำหนัก: 'weightKg',
    'กก.': 'weightKg',
    reason: 'reason',
    สาเหตุ: 'reason',
    claimamount: 'claimAmount',
    claim_amount: 'claimAmount',
    claimvalue: 'claimAmount',
    amount: 'claimAmount',
    total: 'claimAmount',
    มูลค่า: 'claimAmount',
    มูลค่าเคลม: 'claimAmount',
    status: 'status',
    สถานะ: 'status',
    deductstock: 'deductStock',
    deduct_stock: 'deductStock',
    ตัดสต็อก: 'deductStock',
    note: 'note',
    หมายเหตุ: 'note',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Expenses: {
    id: 'id',
    date: 'date',
    วันที่: 'date',
    category: 'category',
    หมวด: 'category',
    หมวดหมู่: 'category',
    amount: 'amount',
    total: 'amount',
    จำนวนเงิน: 'amount',
    ยอด: 'amount',
    description: 'description',
    desc: 'description',
    รายละเอียด: 'description',
    รายการ: 'description',
    note: 'note',
    หมายเหตุ: 'note',
    createdat: 'createdAt',
    updatedat: 'updatedAt',
  },
  Settings: {
    key: 'key',
    value: 'value',
    updatedat: 'updatedAt',
  },
  AuditLog: {
    id: 'id',
    timestamp: 'timestamp',
    action: 'action',
    entitytype: 'entityType',
    entityid: 'entityId',
    summary: 'summary',
    actoremail: 'actorEmail',
    detailsjson: 'detailsJson',
  },
};

export function quoteSheetRange(sheetTitle: string, range = 'A:ZZ'): string {
  const escaped = String(sheetTitle || '').replace(/'/g, "''");
  return `'${escaped}'!${range}`;
}

export function colIndexToLetter(indexOneBased: number): string {
  let n = Math.max(1, Math.floor(indexOneBased));
  let res = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    res = String.fromCharCode(65 + rem) + res;
    n = Math.floor((n - 1) / 26);
  }
  return res || 'A';
}

export function resolveSheetTabs(sheets: SheetInfoItem[]): {
  tabToSheet: Map<TabName, SheetInfoItem>;
  unmatchedSheets: SheetInfoItem[];
} {
  const tabNames = Object.keys(SHEET_TABS) as TabName[];
  const tabToSheet = new Map<TabName, SheetInfoItem>();
  const usedSheetIds = new Set<number>();

  // Pass 1: exact (trimmed case-insensitive) canonical name match
  for (const tab of tabNames) {
    const match = sheets.find(
      (s) => !usedSheetIds.has(s.properties.sheetId) && s.properties.title.trim().toLowerCase() === tab.toLowerCase()
    );
    if (match) {
      tabToSheet.set(tab, match);
      usedSheetIds.add(match.properties.sheetId);
    }
  }

  // Pass 2: alias match (singular / Thai tab names)
  for (const tab of tabNames) {
    if (tabToSheet.has(tab)) continue;
    const aliases = TAB_ALIASES[tab];
    const match = sheets.find((s) => {
      if (usedSheetIds.has(s.properties.sheetId)) return false;
      const clean = s.properties.title.trim().toLowerCase();
      return aliases.includes(clean);
    });
    if (match) {
      tabToSheet.set(tab, match);
      usedSheetIds.add(match.properties.sheetId);
    }
  }

  const unmatchedSheets = sheets.filter((s) => !usedSheetIds.has(s.properties.sheetId));
  return { tabToSheet, unmatchedSheets };
}

export function toBool(v: unknown, fallback = false): boolean {
  if (typeof v === 'boolean') return v;
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes' || s === 'ใช่' || s === 'ตัดสต็อก' || s === 'ใช้งาน') {
    return true;
  }
  if (s === 'false' || s === '0' || s === 'no' || s === 'ไม่' || s === 'ไม่ตัดสต็อก') {
    return false;
  }
  return fallback;
}

export function toNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (v === undefined || v === null) return fallback;
  const cleaned = String(v)
    .trim()
    .replace(/,/g, '')
    .replace(/[฿\s]/g, '');
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  if (Number.isFinite(n)) return n;
  const numMatch = /-?\d+(\.\d+)?/.exec(cleaned);
  if (numMatch) {
    const parsed = Number(numMatch[0]);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function toStr(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

export function mapHeadersToCanonicalFields(tab: TabName, headerRow: unknown[]): string[] {
  const aliases = HEADER_ALIASES[tab];
  const canonicalSet = new Map<string, string>(
    SHEET_TABS[tab].map((c) => [c.toLowerCase(), c])
  );
  return headerRow.map((h) => {
    const clean = String(h ?? '').trim();
    const low = clean.toLowerCase();
    return canonicalSet.get(low) || aliases[low] || clean;
  });
}

export function rowFromRecordForHeaders(
  tab: TabName,
  headers: string[] | undefined,
  record: Record<string, unknown>,
  existingRow?: unknown[]
): unknown[] {
  const cols = headers && headers.length > 0 ? headers : [...SHEET_TABS[tab]];
  return cols.map((col, idx) => {
    if (col && Object.prototype.hasOwnProperty.call(record, col)) {
      const val = record[col];
      if (typeof val === 'boolean') return val ? 'true' : 'false';
      if (val === undefined || val === null) return '';
      return val;
    }
    if (existingRow && idx < existingRow.length && existingRow[idx] !== undefined) {
      return existingRow[idx];
    }
    return '';
  });
}

function parseTabRows(tab: TabName, rawValues: unknown[][]): Record<string, string>[] {
  if (rawValues.length === 0) return [];
  const aliases = HEADER_ALIASES[tab];
  const canonicalSet = new Map<string, string>(
    SHEET_TABS[tab].map((c) => [c.toLowerCase(), c])
  );

  // Locate header row within first 5 rows
  let headerRowIdx = 0;
  let bestScore = -1;
  const maxCheck = Math.min(rawValues.length, 5);
  for (let i = 0; i < maxCheck; i++) {
    const row = rawValues[i] || [];
    let score = 0;
    for (const cell of row) {
      const clean = String(cell ?? '').trim().toLowerCase();
      if (!clean) continue;
      if (canonicalSet.has(clean) || aliases[clean]) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = i;
    }
  }

  const headerCells = rawValues[headerRowIdx] || [];
  if (rawValues.length <= headerRowIdx + 1) return [];

  const headers = headerCells.map((h) => {
    const clean = String(h ?? '').trim();
    const low = clean.toLowerCase();
    return canonicalSet.get(low) || aliases[low] || clean;
  });

  const items: Record<string, string>[] = [];
  for (let r = headerRowIdx + 1; r < rawValues.length; r++) {
    const row = rawValues[r];
    if (!row || row.every((c) => String(c ?? '').trim() === '')) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, cIdx) => {
      if (!h) return;
      obj[h] = toStr(row[cIdx]);
    });
    if (!obj.id && tab !== 'Settings') {
      obj.id = `${tab.toLowerCase()}_row_${r}`;
    }
    items.push(obj);
  }
  return items;
}

function tryExtractJsonBackupFromRaw(rawValues: unknown[][]): Record<string, unknown> | null {
  if (!rawValues || rawValues.length === 0) return null;
  const candidates: string[] = [];

  for (const row of rawValues) {
    for (const cell of row) {
      const s = String(cell ?? '').trim();
      if (s.startsWith('{') && (s.includes('"products"') || s.includes('"bills"') || s.includes('"purchases"'))) {
        candidates.push(s);
      }
    }
  }

  // Also check concatenated chunked cells in column A or B (common GAS backup pattern)
  if (candidates.length === 0) {
    const joinedA = rawValues.map((r) => String(r?.[0] ?? '')).join('').trim();
    if (joinedA.startsWith('{') && joinedA.endsWith('}') && joinedA.includes('"products"')) {
      candidates.push(joinedA);
    }
    const joinedB = rawValues.map((r) => String(r?.[1] ?? '')).join('').trim();
    if (joinedB.startsWith('{') && joinedB.endsWith('}') && joinedB.includes('"products"')) {
      candidates.push(joinedB);
    }
  }

  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const src =
        parsed.data && typeof parsed.data === 'object'
          ? (parsed.data as Record<string, unknown>)
          : parsed;
      if (
        Array.isArray(src.products) ||
        Array.isArray(src.purchases) ||
        Array.isArray(src.loads) ||
        Array.isArray(src.bills)
      ) {
        return src;
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return null;
}

function inferTabFromHeaders(rawValues: unknown[][]): TabName | null {
  const maxCheck = Math.min(rawValues.length, 3);
  for (let i = 0; i < maxCheck; i++) {
    const row = rawValues[i] || [];
    const cols = new Set(row.map((c) => String(c ?? '').trim().toLowerCase()).filter(Boolean));
    if (cols.size < 2) continue;
    if ((cols.has('billno') || cols.has('เลขที่บิล') || cols.has('เลขบิล')) && (cols.has('weightkg') || cols.has('kg') || cols.has('ยอดบิล') || cols.has('totalamount') || cols.has('total') || cols.has('ลูกค้า') || cols.has('customer'))) {
      return cols.has('amount') && cols.has('method') ? 'Collections' : 'Bills';
    }
    if ((cols.has('method') || cols.has('วิธีรับเงิน') || cols.has('วิธี')) && (cols.has('amount') || cols.has('จำนวนเงิน'))) {
      return 'Collections';
    }
    if ((cols.has('claimvalue') || cols.has('claimamount') || cols.has('มูลค่าเคลม') || cols.has('สาเหตุ')) && (cols.has('productid') || cols.has('product') || cols.has('สินค้า'))) {
      return 'Claims';
    }
    if ((cols.has('category') || cols.has('หมวด') || cols.has('หมวดหมู่')) && (cols.has('amount') || cols.has('จำนวนเงิน'))) {
      return 'Expenses';
    }
    if ((cols.has('loadtype') || cols.has('vehicle') || cols.has('ทะเบียนรถ') || cols.has('ขึ้นรถ กก.')) && (cols.has('productid') || cols.has('product') || cols.has('สินค้า'))) {
      return 'Loads';
    }
    if ((cols.has('supplierid') || cols.has('supplier') || cols.has('ผู้ขาย')) && (cols.has('productid') || cols.has('product') || cols.has('สินค้า'))) {
      return 'Purchases';
    }
  }
  return null;
}

export function buildShopDataFromBatchGet(params: {
  spreadsheetId: string;
  spreadsheetUrl: string;
  spreadsheetTitle?: string;
  tabOrder: TabName[];
  tabToSheet: Map<TabName, SheetInfoItem>;
  unmatchedSheets: SheetInfoItem[];
  valueRanges: Array<{ range?: string; values?: unknown[][] }>;
}): {
  data: ShopData;
  ownerPasswordHash: string;
  shopUsers: ShopUserRecord[];
  sheetMetaMap: Map<TabName, number>;
  tabTitleMap: Map<TabName, string>;
} {
  const {
    spreadsheetId,
    spreadsheetUrl,
    spreadsheetTitle,
    tabOrder,
    tabToSheet,
    unmatchedSheets,
    valueRanges,
  } = params;

  const sheetMetaMap = new Map<TabName, number>();
  const tabTitleMap = new Map<TabName, string>();
  const rowsByTab = new Map<TabName, Record<string, string>[]>();
  const sheetTabsInfo: SheetTabDiagnostic[] = [];

  tabOrder.forEach((tab, idx) => {
    const info = tabToSheet.get(tab);
    if (info) {
      sheetMetaMap.set(tab, info.properties.sheetId);
      tabTitleMap.set(tab, info.properties.title);
    }
    const rawValues = valueRanges[idx]?.values || [];
    const parsed = parseTabRows(tab, rawValues);
    rowsByTab.set(tab, parsed);
    if (info) {
      sheetTabsInfo.push({
        title: info.properties.title,
        mappedTo: tab,
        rowCount: parsed.length,
      });
    }
  });

  // Check unmatched tabs for inferred entity tables or JSON backup
  let jsonFallback: Record<string, unknown> | null = null;
  for (let idx = 0; idx < unmatchedSheets.length; idx++) {
    const sheet = unmatchedSheets[idx];
    const rawValues = valueRanges[tabOrder.length + idx]?.values || [];
    let mappedTo = 'ไม่ตรงกับแท็บมาตรฐาน';
    let parsedRowCount = Math.max(0, rawValues.length - (rawValues.length > 0 ? 1 : 0));
    if (rawValues.length > 0) {
      const inferred = inferTabFromHeaders(rawValues);
      if (inferred && (rowsByTab.get(inferred) || []).length === 0) {
        const parsed = parseTabRows(inferred, rawValues);
        if (parsed.length > 0) {
          rowsByTab.set(inferred, parsed);
          sheetMetaMap.set(inferred, sheet.properties.sheetId);
          tabTitleMap.set(inferred, sheet.properties.title);
          mappedTo = `${inferred} (ตรวจพบอัตโนมัติ)`;
          parsedRowCount = parsed.length;
        }
      } else if (!jsonFallback) {
        const extracted = tryExtractJsonBackupFromRaw(rawValues);
        if (extracted) {
          jsonFallback = extracted;
          mappedTo = 'JSON Backup';
        }
      }
    }
    sheetTabsInfo.push({
      title: sheet.properties.title,
      mappedTo,
      rowCount: parsedRowCount,
    });
  }

  // If tabular rows are empty and a JSON backup tab was found, hydrate from JSON
  const hasAnyTxRows =
    (rowsByTab.get('Purchases')?.length || 0) > 0 ||
    (rowsByTab.get('Loads')?.length || 0) > 0 ||
    (rowsByTab.get('Bills')?.length || 0) > 0 ||
    (rowsByTab.get('Collections')?.length || 0) > 0 ||
    (rowsByTab.get('Expenses')?.length || 0) > 0 ||
    (rowsByTab.get('Claims')?.length || 0) > 0;

  if (!hasAnyTxRows && jsonFallback) {
    const mergeArray = (tab: TabName, arr: unknown) => {
      if (!Array.isArray(arr) || arr.length === 0) return;
      const existing = rowsByTab.get(tab) || [];
      const mapped = arr
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x, idx) => {
          const rec: Record<string, string> = {};
          for (const [k, v] of Object.entries(x)) {
            const alias = HEADER_ALIASES[tab][k.toLowerCase()] || k;
            rec[alias] = toStr(v);
          }
          if (!rec.id) rec.id = `${tab.toLowerCase()}_json_${idx + 1}`;
          return rec;
        });

      if (existing.length > 0) {
        const seenIds = new Set(existing.map((r) => r.id));
        const merged = [...existing];
        for (const item of mapped) {
          if (!seenIds.has(item.id)) {
            merged.push(item);
            seenIds.add(item.id);
          }
        }
        rowsByTab.set(tab, merged);
      } else {
        rowsByTab.set(tab, mapped);
      }
    };
    mergeArray('Products', jsonFallback.products);
    mergeArray('Suppliers', jsonFallback.suppliers);
    mergeArray('Customers', jsonFallback.customers);
    mergeArray('Purchases', jsonFallback.purchases);
    mergeArray('Loads', jsonFallback.loads);
    mergeArray('Bills', jsonFallback.bills);
    mergeArray('Collections', jsonFallback.collections);
    mergeArray('Claims', jsonFallback.claims);
    mergeArray('Expenses', jsonFallback.expenses);
  }

  const products: Product[] = (rowsByTab.get('Products') || []).map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    unitKg: toNum(r.unitKg, 10),
    active: toBool(r.active, true),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));

  const suppliers: Supplier[] = (rowsByTab.get('Suppliers') || []).map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    phone: r.phone,
    note: r.note,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));

  const customers: Customer[] = (rowsByTab.get('Customers') || []).map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    phone: r.phone,
    note: r.note,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));

  // Build ID + Name + Code lookups so sheets storing names still link cleanly
  const prodById = new Set(products.map((p) => p.id));
  const prodByNameOrCode = new Map<string, string>();
  for (const p of products) {
    if (p.name) prodByNameOrCode.set(p.name.trim().toLowerCase(), p.id);
    if (p.code) prodByNameOrCode.set(p.code.trim().toLowerCase(), p.id);
  }
  const resolveProductId = (raw: string) => {
    const val = toStr(raw).trim();
    if (!val || prodById.has(val)) return val;
    return prodByNameOrCode.get(val.toLowerCase()) || val;
  };

  const supById = new Set(suppliers.map((s) => s.id));
  const supByNameOrCode = new Map<string, string>();
  for (const s of suppliers) {
    if (s.name) supByNameOrCode.set(s.name.trim().toLowerCase(), s.id);
    if (s.code) supByNameOrCode.set(s.code.trim().toLowerCase(), s.id);
  }
  const resolveSupplierId = (raw: string) => {
    const val = toStr(raw).trim();
    if (!val || supById.has(val)) return val;
    return supByNameOrCode.get(val.toLowerCase()) || val;
  };

  const custById = new Set(customers.map((c) => c.id));
  const custByNameOrCode = new Map<string, string>();
  for (const c of customers) {
    if (c.name) custByNameOrCode.set(c.name.trim().toLowerCase(), c.id);
    if (c.code) custByNameOrCode.set(c.code.trim().toLowerCase(), c.id);
  }
  const resolveCustomerId = (raw: string) => {
    const val = toStr(raw).trim();
    if (!val || custById.has(val)) return val;
    return custByNameOrCode.get(val.toLowerCase()) || val;
  };

  const parseRecordDate = (rawDate: unknown, fallbackCreatedAt?: unknown): string => {
    return tryParseDateISO(rawDate) || tryParseDateISO(fallbackCreatedAt) || normalizeDateISO(undefined);
  };

  const purchases: Purchase[] = (rowsByTab.get('Purchases') || []).map((r) => {
    const qty = toNum(r.qty, 0);
    const unitKg = toNum(r.unitKg, 10);
    const totalKgRaw = toNum(r.totalKg, 0);
    const totalKg = totalKgRaw > 0 ? totalKgRaw : qty * unitKg;
    const pricePerKg = toNum(r.pricePerKg, 0);
    const totalAmountRaw = toNum(r.totalAmount, 0);
    const totalAmount = totalAmountRaw > 0 ? totalAmountRaw : totalKg * pricePerKg;
    return {
      id: r.id,
      date: parseRecordDate(r.date, r.createdAt),
      productId: resolveProductId(r.productId),
      supplierId: resolveSupplierId(r.supplierId),
      qty: qty || totalKg,
      unitKg,
      totalKg,
      pricePerKg,
      totalAmount,
      note: toStr(r.note),
      createdAt: toStr(r.createdAt),
      updatedAt: toStr(r.updatedAt),
    };
  });

  const loads: Load[] = (rowsByTab.get('Loads') || []).map((r) => ({
    id: r.id,
    date: parseRecordDate(r.date, r.createdAt),
    loadType: toStr(r.loadType) || 'ส่งลูกค้า',
    productId: resolveProductId(r.productId),
    customerId: resolveCustomerId(r.customerId),
    totalKg: toNum(r.totalKg, 0),
    vehicle: toStr(r.vehicle),
    note: toStr(r.note),
    createdAt: toStr(r.createdAt),
    updatedAt: toStr(r.updatedAt),
  }));

  const bills: Bill[] = (rowsByTab.get('Bills') || []).map((r) => {
    const weightKg = toNum(r.weightKg, 0);
    const pricePerKg = toNum(r.pricePerKg, 0);
    const totalAmountRaw = toNum(r.totalAmount, 0);
    const totalAmount = totalAmountRaw > 0 ? totalAmountRaw : weightKg * pricePerKg;
    const loadId = toStr(r.loadId);
    return {
      id: r.id,
      billNo: toStr(r.billNo),
      date: parseRecordDate(r.date, r.createdAt),
      loadId,
      productId: resolveProductId(r.productId),
      customerId: resolveCustomerId(r.customerId),
      weightKg,
      pricePerKg,
      totalAmount,
      note: toStr(r.note),
      legacy: toBool(r.legacy, !loadId),
      createdAt: toStr(r.createdAt),
      updatedAt: toStr(r.updatedAt),
    };
  });

  const collections: Collection[] = (rowsByTab.get('Collections') || []).map((r) => ({
    id: r.id,
    date: parseRecordDate(r.date, r.createdAt),
    billId: toStr(r.billId),
    billNo: toStr(r.billNo),
    billDate: r.billDate ? normalizeDateISO(r.billDate) : '',
    customerId: resolveCustomerId(r.customerId),
    productId: resolveProductId(r.productId),
    amount: toNum(r.amount, 0),
    method: (['สด', 'โอน', 'เช็ค'].includes(r.method) ? r.method : 'สด') as CollectionMethod,
    status: (r.status === 'ค้างเก็บ' ? 'ค้างเก็บ' : 'เก็บแล้ว') as CollectionStatus,
    note: toStr(r.note),
    createdAt: toStr(r.createdAt),
    updatedAt: toStr(r.updatedAt),
  }));

  const claims: Claim[] = (rowsByTab.get('Claims') || []).map((r) => ({
    id: r.id,
    date: parseRecordDate(r.date, r.createdAt),
    productId: resolveProductId(r.productId),
    supplierId: resolveSupplierId(r.supplierId),
    weightKg: toNum(r.weightKg, 0),
    reason: toStr(r.reason) || 'อื่น ๆ',
    claimAmount: toNum(r.claimAmount, 0),
    status: (['รอดำเนินการ', 'ชดเชยแล้ว', 'ไม่อนุมัติ'].includes(r.status)
      ? r.status
      : 'รอดำเนินการ') as ClaimStatus,
    deductStock: toBool(r.deductStock, false),
    note: toStr(r.note),
    createdAt: toStr(r.createdAt),
    updatedAt: toStr(r.updatedAt),
  }));

  const expenses: Expense[] = (rowsByTab.get('Expenses') || []).map((r) => ({
    id: r.id,
    date: parseRecordDate(r.date, r.createdAt),
    category: toStr(r.category) || 'อื่นๆ',
    amount: toNum(r.amount, 0),
    description: toStr(r.description),
    note: toStr(r.note),
    createdAt: toStr(r.createdAt),
    updatedAt: toStr(r.updatedAt),
  }));

  const auditLogs: AuditLogEntry[] = (rowsByTab.get('AuditLog') || [])
    .map((r) => ({
      id: r.id,
      timestamp: toStr(r.timestamp),
      action: toStr(r.action),
      entityType: toStr(r.entityType),
      entityId: toStr(r.entityId),
      summary: toStr(r.summary),
      actorEmail: toStr(r.actorEmail),
      detailsJson: toStr(r.detailsJson),
    }))
    .reverse();

  const settingsMap = new Map<string, string>();
  for (const r of rowsByTab.get('Settings') || []) {
    if (r.key) settingsMap.set(r.key, r.value || '');
  }

  const parseJsonArr = (raw: string | undefined, fallback: string[]): string[] => {
    if (!raw) return fallback;
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p) && p.length > 0 ? p.map(String) : fallback;
    } catch {
      return fallback;
    }
  };

  const costMethodRaw = settingsMap.get('costMethod');
  const costMethod: CostMethod =
    costMethodRaw === 'WEIGHTED_AVG' || costMethodRaw === 'CASH_FLOW'
      ? costMethodRaw
      : 'UNSPECIFIED';

  const parseShopUsers = (raw: string | undefined): ShopUserRecord[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((u): u is Record<string, unknown> => Boolean(u && typeof u === 'object'))
        .map((u, idx) => ({
          id: toStr(u.id).trim() || `usr_${idx + 1}`,
          username: toStr(u.username).trim().toLowerCase(),
          displayName: toStr(u.displayName).trim() || toStr(u.username).trim(),
          role: (u.role === 'staff' ? 'staff' : 'owner') as 'owner' | 'staff',
          active: toBool(u.active, true),
          passwordHash: toStr(u.passwordHash).trim(),
          createdAt: toStr(u.createdAt),
          updatedAt: toStr(u.updatedAt),
        }))
        .filter((u) => u.username && u.passwordHash);
    } catch {
      return [];
    }
  };

  const shopUsers = parseShopUsers(settingsMap.get('shopUsers'));
  const safeUserSummaries: ShopUserSummary[] = shopUsers.map((u) => ({
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    active: u.active,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  }));

  const settings: ShopSettings = {
    ownerEmail: settingsMap.get('ownerEmail') || '',
    expenseCategories: parseJsonArr(settingsMap.get('expenseCategories'), [
      'ค่าขนส่ง',
      'ค่าแรง',
      'ค่าน้ำมัน',
      'ค่าเช่า',
      'ค่าน้ำ/ไฟ',
      'วัสดุสิ้นเปลือง',
      'ซ่อมบำรุง',
      'อื่นๆ',
    ]),
    loadTypes: parseJsonArr(settingsMap.get('loadTypes'), ['ส่งลูกค้า']),
    claimReasons: parseJsonArr(settingsMap.get('claimReasons'), [
      'ช้ำ/เสียหาย',
      'น้ำหนักขาด',
      'คุณภาพไม่ตรง',
      'อื่น ๆ',
    ]),
    sessionTimeoutMinutes: toNum(settingsMap.get('sessionTimeoutMinutes'), 480),
    lastBackupDate: settingsMap.get('lastBackupDate') || '',
    costMethod,
    users: safeUserSummaries,
  };

  const ownerPasswordHash = settingsMap.get('ownerPasswordHash') || '';

  return {
    data: {
      products,
      suppliers,
      customers,
      purchases,
      loads,
      bills,
      collections,
      claims,
      expenses,
      auditLogs,
      settings,
      spreadsheetId,
      spreadsheetUrl:
        spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
      spreadsheetTitle,
      sheetTabsInfo,
      lastSyncedAt: new Date().toISOString(),
    },
    ownerPasswordHash,
    shopUsers,
    sheetMetaMap,
    tabTitleMap,
  };
}
