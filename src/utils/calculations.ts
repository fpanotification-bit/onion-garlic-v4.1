import type {
  Bill,
  BillCollectionStatus,
  BillGroupSummary,
  BillWithCollection,
  Claim,
  Collection,
  Customer,
  IntegrityIssue,
  Load,
  LoadBillingStatus,
  LoadWithStatus,
  Product,
  Purchase,
  ShopData,
  StockLedgerRow,
  StockSummary,
  Supplier,
} from '../types/shop';

const EPS = 0.005;

export function round2(val: number): number {
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}

export function round3(val: number): number {
  return Math.round((Number(val) + Number.EPSILON) * 1000) / 1000;
}

export function formatBaht(val: number): string {
  const num = Number.isFinite(val) ? val : 0;
  return new Intl.NumberFormat('th-TH', {
    style: 'currency',
    currency: 'THB',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatKg(val: number): string {
  const num = Number.isFinite(val) ? val : 0;
  return `${new Intl.NumberFormat('th-TH', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(num)} กก.`;
}

export function formatNumber(val: number, decimals = 2): string {
  const num = Number.isFinite(val) ? val : 0;
  return new Intl.NumberFormat('th-TH', {
    minimumFractionDigits: num % 1 === 0 ? 0 : decimals,
    maximumFractionDigits: decimals,
  }).format(num);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toCEYear(year: number): number {
  if (!Number.isFinite(year)) return year;
  if (year >= 2400) return year - 543;
  return year;
}

function isValidYMD(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1900 || y > 2300 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function formatYMDParts(y: number, m: number, d: number): string | null {
  const ceYear = toCEYear(y);
  if (!isValidYMD(ceYear, m, d)) return null;
  return `${ceYear}-${pad2(m)}-${pad2(d)}`;
}

const THAI_MONTH_MAP: Record<string, number> = {
  'ม.ค.': 1,
  'ม.ค': 1,
  มกราคม: 1,
  'ก.พ.': 2,
  'ก.พ': 2,
  กุมภาพันธ์: 2,
  'มี.ค.': 3,
  'มี.ค': 3,
  มีนาคม: 3,
  'เม.ย.': 4,
  'เม.ย': 4,
  เมษายน: 4,
  'พ.ค.': 5,
  'พ.ค': 5,
  พฤษภาคม: 5,
  'มิ.ย.': 6,
  'มิ.ย': 6,
  มิถุนายน: 6,
  'ก.ค.': 7,
  'ก.ค': 7,
  กรกฎาคม: 7,
  'ส.ค.': 8,
  'ส.ค': 8,
  สิงหาคม: 8,
  'ก.ย.': 9,
  'ก.ย': 9,
  กันยายน: 9,
  'ต.ค.': 10,
  'ต.ค': 10,
  ตุลาคม: 10,
  'พ.ย.': 11,
  'พ.ย': 11,
  พฤศจิกายน: 11,
  'ธ.ค.': 12,
  'ธ.ค': 12,
  ธันวาคม: 12,
};

export function formatThaiDate(isoDate: string): string {
  if (!isoDate) return '-';
  const norm = tryParseDateISO(isoDate);
  if (!norm) return isoDate;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(norm);
  if (!match) return isoDate;
  const year = Number(match[1]) + 543;
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const thaiMonths = [
    'ม.ค.',
    'ก.พ.',
    'มี.ค.',
    'เม.ย.',
    'พ.ค.',
    'มิ.ย.',
    'ก.ค.',
    'ส.ค.',
    'ก.ย.',
    'ต.ค.',
    'พ.ย.',
    'ธ.ค.',
  ];
  const m = thaiMonths[monthIdx] || match[2];
  return `${day} ${m} ${year}`;
}

export function formatThaiDateTime(isoString: string): string {
  if (!isoString) return '-';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return isoString;
  return d.toLocaleString('th-TH', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getTodayISO(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US-u-ca-gregory', {
      timeZone: 'Asia/Bangkok',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) {
      return `${toCEYear(Number(y))}-${m}-${d}`;
    }
  } catch {
    // fallback below
  }
  const now = new Date();
  const y = toCEYear(now.getFullYear());
  const m = pad2(now.getMonth() + 1);
  const d = pad2(now.getDate());
  return `${y}-${m}-${d}`;
}

export function tryParseDateISO(input: unknown): string | null {
  if (input === undefined || input === null || input === '') return null;

  // Google Sheets / Excel serial date number (handles CE 1954-2173 and BE-year serials like 244693)
  if (typeof input === 'number' || /^\d{5,6}(\.\d+)?$/.test(String(input).trim())) {
    const num = Number(input);
    if (Number.isFinite(num) && num >= 20000 && num <= 300000) {
      const utcMs = Date.UTC(1899, 11, 30) + Math.floor(num) * 86400000;
      const dt = new Date(utcMs);
      return formatYMDParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
  }

  const s = String(input).trim();
  if (!s) return null;

  // 1. YYYY-MM-DD or YYYY/MM/DD (supports BE year >= 2400 and ISO timestamps)
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (isoMatch) {
    const formatted = formatYMDParts(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    if (formatted) return formatted;
  }

  // 2. DD/MM/YYYY or D-M-YYYY (Thai standard day-first, plus fallback if month > 12)
  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s.*)?$/.exec(s);
  if (dmyMatch) {
    let p1 = Number(dmyMatch[1]);
    let p2 = Number(dmyMatch[2]);
    let yr = Number(dmyMatch[3]);
    if (yr < 100) {
      // 2-digit Thai year (e.g. 68, 69 -> 2568, 2569) vs CE year (e.g. 25, 26 -> 2025, 2026)
      yr = yr >= 45 ? 2500 + yr : 2000 + yr;
    }
    // If second number > 12 and first <= 12, treat as MM/DD/YYYY
    if (p2 > 12 && p1 <= 12) {
      const tmp = p1;
      p1 = p2;
      p2 = tmp;
    }
    const formatted = formatYMDParts(yr, p2, p1);
    if (formatted) return formatted;
  }

  // 3. Thai text date e.g. "9 ธ.ค. 2569" or "9 ธันวาคม 69"
  const thaiTextMatch = /^(\d{1,2})\s+([^\s\d]+)\s+(\d{2,4})(?:\s.*)?$/.exec(s);
  if (thaiTextMatch) {
    const day = Number(thaiTextMatch[1]);
    const monthNum = THAI_MONTH_MAP[thaiTextMatch[2].trim()];
    let yr = Number(thaiTextMatch[3]);
    if (monthNum) {
      if (yr < 100) {
        yr = yr >= 45 ? 2500 + yr : 2000 + yr;
      }
      const formatted = formatYMDParts(yr, monthNum, day);
      if (formatted) return formatted;
    }
  }

  // 4. Generic JS Date fallback (skip bare numbers like "0" which JS turns into 2000-01-01)
  if (!/^\d+(\.\d+)?$/.test(s) && /\d{4}/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      const formatted = formatYMDParts(d.getFullYear(), d.getMonth() + 1, d.getDate());
      if (formatted) return formatted;
    }
  }

  return null;
}

export function normalizeDateISO(input: unknown): string {
  return tryParseDateISO(input) || getTodayISO();
}

export function coerceDateInputValue(raw: string): string {
  if (!raw) return raw;
  const head = Number(raw.slice(0, 4));
  if (Number.isFinite(head) && head >= 2400) {
    return tryParseDateISO(raw) || raw;
  }
  return raw;
}

export function computeStockSummaries(
  products: Product[],
  purchases: Purchase[],
  loads: Load[],
  claims: Claim[]
): StockSummary[] {
  return products.map((product) => {
    const purchasedKg = round3(
      purchases
        .filter((p) => p.productId === product.id)
        .reduce((sum, p) => sum + Number(p.totalKg || 0), 0)
    );
    const loadedKg = round3(
      loads
        .filter((l) => l.productId === product.id)
        .reduce((sum, l) => sum + Number(l.totalKg || 0), 0)
    );
    const claimedDeductKg = round3(
      claims
        .filter((c) => c.productId === product.id && Boolean(c.deductStock))
        .reduce((sum, c) => sum + Number(c.weightKg || 0), 0)
    );
    const remainingKg = round3(purchasedKg - loadedKg - claimedDeductKg);
    return {
      productId: product.id,
      productName: product.name,
      productCode: product.code,
      unitKg: Number(product.unitKg || 10),
      active: Boolean(product.active),
      purchasedKg,
      loadedKg,
      claimedDeductKg,
      remainingKg,
    };
  });
}

export function getAvailableStockForProduct(
  productId: string,
  purchases: Purchase[],
  loads: Load[],
  claims: Claim[],
  excludeLoadId?: string
): number {
  const purchasedKg = purchases
    .filter((p) => p.productId === productId)
    .reduce((sum, p) => sum + Number(p.totalKg || 0), 0);
  const loadedKg = loads
    .filter((l) => l.productId === productId && l.id !== excludeLoadId)
    .reduce((sum, l) => sum + Number(l.totalKg || 0), 0);
  const claimedDeductKg = claims
    .filter((c) => c.productId === productId && Boolean(c.deductStock))
    .reduce((sum, c) => sum + Number(c.weightKg || 0), 0);
  return round3(purchasedKg - loadedKg - claimedDeductKg);
}

export function computeLoadsWithStatus(loads: Load[], bills: Bill[]): LoadWithStatus[] {
  return loads.map((load) => {
    const billedKg = round3(
      bills
        .filter((b) => b.loadId === load.id)
        .reduce((sum, b) => sum + Number(b.weightKg || 0), 0)
    );
    const remainingKg = round3(Number(load.totalKg || 0) - billedKg);
    let status: LoadBillingStatus = 'รอตัดบิล';
    if (billedKg <= EPS) {
      status = 'รอตัดบิล';
    } else if (billedKg < Number(load.totalKg || 0) - EPS) {
      status = 'ตัดบิลบางส่วน';
    } else if (Math.abs(billedKg - Number(load.totalKg || 0)) <= EPS) {
      status = 'ตัดบิลครบ';
    } else {
      status = 'เกินจำนวน';
    }
    return {
      ...load,
      billedKg,
      remainingKg,
      status,
    };
  });
}

/**
 * Computes collection status for each Bill, ensuring:
 * 1) Only status === 'เก็บแล้ว' counts as actual collected amount.
 * 2) Direct billId collections are applied first.
 * 3) Any legacy/group collections without a specific billId (or matching billNo+billDate)
 *    are distributed FIFO across matching bills.
 */
export function computeBillsWithCollections(
  bills: Bill[],
  collections: Collection[]
): BillWithCollection[] {
  const sortedBills = [...bills].sort((a, b) => {
    const d = (a.date || '').localeCompare(b.date || '');
    if (d !== 0) return d;
    return (a.createdAt || '').localeCompare(b.createdAt || '');
  });

  const paidByBillId = new Map<string, number>();
  const pendingPromiseByBillId = new Map<string, number>();
  const billIdSet = new Set(sortedBills.map((b) => b.id));

  const unlinkedCollected: Collection[] = [];
  const unlinkedPending: Collection[] = [];

  for (const col of collections) {
    const amt = Number(col.amount || 0);
    if (col.billId && billIdSet.has(col.billId)) {
      if (col.status === 'เก็บแล้ว') {
        paidByBillId.set(col.billId, round2((paidByBillId.get(col.billId) || 0) + amt));
      } else {
        pendingPromiseByBillId.set(
          col.billId,
          round2((pendingPromiseByBillId.get(col.billId) || 0) + amt)
        );
      }
    } else {
      if (col.status === 'เก็บแล้ว') {
        unlinkedCollected.push(col);
      } else {
        unlinkedPending.push(col);
      }
    }
  }

  // Distribute unlinked/group collections FIFO by billNo + billDate (or billNo + customerId)
  const allocateFIFO = (col: Collection, targetMap: Map<string, number>) => {
    let remaining = Number(col.amount || 0);
    if (remaining <= 0) return;

    const matchingBills = sortedBills.filter((b) => {
      if (col.billNo && col.billDate) {
        return b.billNo === col.billNo && b.date === col.billDate;
      }
      if (col.billNo && col.customerId) {
        return b.billNo === col.billNo && b.customerId === col.customerId;
      }
      if (col.billNo) {
        return b.billNo === col.billNo;
      }
      return col.customerId ? b.customerId === col.customerId : false;
    });

    for (let i = 0; i < matchingBills.length && remaining > EPS; i++) {
      const b = matchingBills[i];
      const alreadyPaid = paidByBillId.get(b.id) || 0;
      const room = Math.max(0, round2(Number(b.totalAmount || 0) - alreadyPaid));
      const isLast = i === matchingBills.length - 1;
      const take = isLast ? remaining : Math.min(remaining, room);
      if (take > 0) {
        targetMap.set(b.id, round2((targetMap.get(b.id) || 0) + take));
        remaining = round2(remaining - take);
      }
    }
  };

  for (const col of unlinkedCollected) {
    allocateFIFO(col, paidByBillId);
  }
  for (const col of unlinkedPending) {
    allocateFIFO(col, pendingPromiseByBillId);
  }

  return bills.map((bill) => {
    const paidAmount = round2(paidByBillId.get(bill.id) || 0);
    const pendingPromiseAmount = round2(pendingPromiseByBillId.get(bill.id) || 0);
    const outstandingAmount = round2(Number(bill.totalAmount || 0) - paidAmount);
    let collectionStatus: BillCollectionStatus = 'ยังไม่เก็บ';
    if (paidAmount <= EPS) {
      collectionStatus = 'ยังไม่เก็บ';
    } else if (paidAmount < Number(bill.totalAmount || 0) - 0.01) {
      collectionStatus = 'เก็บบางส่วน';
    } else {
      collectionStatus = 'เก็บครบแล้ว';
    }
    return {
      ...bill,
      paidAmount,
      pendingPromiseAmount,
      outstandingAmount,
      collectionStatus,
    };
  });
}

export function computeBillGroups(billsWithCol: BillWithCollection[]): BillGroupSummary[] {
  const groups = new Map<string, BillWithCollection[]>();
  for (const b of billsWithCol) {
    const key = `${b.billNo || b.id}__${b.date}`;
    const arr = groups.get(key) || [];
    arr.push(b);
    groups.set(key, arr);
  }

  const summaries: BillGroupSummary[] = [];
  for (const [groupKey, items] of groups.entries()) {
    const sortedItems = [...items].sort((a, b) =>
      (a.createdAt || '').localeCompare(b.createdAt || '')
    );
    const first = sortedItems[0];
    const totalAmount = round2(
      sortedItems.reduce((s, i) => s + Number(i.totalAmount || 0), 0)
    );
    const totalWeightKg = round3(
      sortedItems.reduce((s, i) => s + Number(i.weightKg || 0), 0)
    );
    const paidAmount = round2(sortedItems.reduce((s, i) => s + i.paidAmount, 0));
    const pendingPromiseAmount = round2(
      sortedItems.reduce((s, i) => s + i.pendingPromiseAmount, 0)
    );
    const outstandingAmount = round2(totalAmount - paidAmount);
    let collectionStatus: BillCollectionStatus = 'ยังไม่เก็บ';
    if (paidAmount <= EPS) {
      collectionStatus = 'ยังไม่เก็บ';
    } else if (paidAmount < totalAmount - 0.01) {
      collectionStatus = 'เก็บบางส่วน';
    } else {
      collectionStatus = 'เก็บครบแล้ว';
    }
    summaries.push({
      groupKey,
      billNo: first.billNo,
      date: first.date,
      customerId: first.customerId,
      items: sortedItems,
      totalAmount,
      totalWeightKg,
      paidAmount,
      pendingPromiseAmount,
      outstandingAmount,
      collectionStatus,
    });
  }

  return summaries.sort((a, b) => b.date.localeCompare(a.date));
}

export function buildStockLedger(
  products: Product[],
  suppliers: Supplier[],
  customers: Customer[],
  purchases: Purchase[],
  loads: Load[],
  claims: Claim[],
  productIdFilter?: string
): StockLedgerRow[] {
  const productMap = new Map(products.map((p) => [p.id, p]));
  const supplierMap = new Map(suppliers.map((s) => [s.id, s]));
  const customerMap = new Map(customers.map((c) => [c.id, c]));

  type RawEvent = Omit<StockLedgerRow, 'balanceKg'> & { sortOrder: number };
  const events: RawEvent[] = [];

  for (const p of purchases) {
    if (productIdFilter && p.productId !== productIdFilter) continue;
    events.push({
      id: `pur_${p.id}`,
      date: p.date,
      createdAt: p.createdAt,
      productId: p.productId,
      productName: productMap.get(p.productId)?.name || 'ไม่ระบุสินค้า',
      type: 'ซื้อเข้า',
      refLabel: `${p.qty} หน่วย × ${p.unitKg} กก.`,
      counterpartyName: supplierMap.get(p.supplierId)?.name || 'ไม่ระบุผู้ขาย',
      inKg: Number(p.totalKg || 0),
      outKg: 0,
      claimKg: 0,
      note: p.note,
      sortOrder: 1,
    });
  }

  for (const l of loads) {
    if (productIdFilter && l.productId !== productIdFilter) continue;
    events.push({
      id: `load_${l.id}`,
      date: l.date,
      createdAt: l.createdAt,
      productId: l.productId,
      productName: productMap.get(l.productId)?.name || 'ไม่ระบุสินค้า',
      type: 'ขึ้นรถ',
      refLabel: `${l.loadType}${l.vehicle ? ` (${l.vehicle})` : ''}`,
      counterpartyName: customerMap.get(l.customerId)?.name || 'ไม่ระบุลูกค้า',
      inKg: 0,
      outKg: Number(l.totalKg || 0),
      claimKg: 0,
      note: l.note,
      sortOrder: 2,
    });
  }

  for (const c of claims) {
    if (!c.deductStock) continue;
    if (productIdFilter && c.productId !== productIdFilter) continue;
    events.push({
      id: `claim_${c.id}`,
      date: c.date,
      createdAt: c.createdAt,
      productId: c.productId,
      productName: productMap.get(c.productId)?.name || 'ไม่ระบุสินค้า',
      type: 'เคลมตัดสต็อก',
      refLabel: `${c.reason} (${c.status})`,
      counterpartyName: supplierMap.get(c.supplierId)?.name || 'ไม่ระบุผู้ขาย',
      inKg: 0,
      outKg: 0,
      claimKg: Number(c.weightKg || 0),
      note: c.note,
      sortOrder: 3,
    });
  }

  events.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return (a.createdAt || '').localeCompare(b.createdAt || '');
  });

  const runningByProduct = new Map<string, number>();
  return events.map((ev) => {
    const prev = runningByProduct.get(ev.productId) || 0;
    const next = round3(prev + ev.inKg - ev.outKg - ev.claimKg);
    runningByProduct.set(ev.productId, next);
    const { sortOrder: _ignored, ...rest } = ev;
    return {
      ...rest,
      balanceKg: next,
    };
  });
}

export function findIntegrityIssues(data: ShopData): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];
  const productIds = new Set(data.products.map((p) => p.id));
  const supplierIds = new Set(data.suppliers.map((s) => s.id));
  const customerIds = new Set(data.customers.map((c) => c.id));
  const loadIds = new Set(data.loads.map((l) => l.id));
  const billIds = new Set(data.bills.map((b) => b.id));

  for (const p of data.purchases) {
    if (!productIds.has(p.productId)) {
      issues.push({
        id: `pur-prod-${p.id}`,
        severity: 'error',
        entityType: 'Purchases',
        entityId: p.id,
        message: `รายการซื้อวันที่ ${formatThaiDate(p.date)} อ้างอิงรหัสสินค้าที่ไม่มีอยู่ (${p.productId})`,
      });
    }
    if (p.supplierId && !supplierIds.has(p.supplierId)) {
      issues.push({
        id: `pur-sup-${p.id}`,
        severity: 'warning',
        entityType: 'Purchases',
        entityId: p.id,
        message: `รายการซื้อวันที่ ${formatThaiDate(p.date)} อ้างอิงผู้ขายที่ไม่มีอยู่ (${p.supplierId})`,
      });
    }
  }

  for (const l of data.loads) {
    if (!productIds.has(l.productId)) {
      issues.push({
        id: `load-prod-${l.id}`,
        severity: 'error',
        entityType: 'Loads',
        entityId: l.id,
        message: `รายการขึ้นรถวันที่ ${formatThaiDate(l.date)} อ้างอิงรหัสสินค้าที่ไม่มีอยู่ (${l.productId})`,
      });
    }
    if (l.customerId && !customerIds.has(l.customerId)) {
      issues.push({
        id: `load-cust-${l.id}`,
        severity: 'warning',
        entityType: 'Loads',
        entityId: l.id,
        message: `รายการขึ้นรถวันที่ ${formatThaiDate(l.date)} อ้างอิงลูกค้าที่ไม่มีอยู่ (${l.customerId})`,
      });
    }
  }

  const loadsWithStatus = computeLoadsWithStatus(data.loads, data.bills);
  for (const l of loadsWithStatus) {
    if (l.status === 'เกินจำนวน') {
      issues.push({
        id: `load-over-${l.id}`,
        severity: 'warning',
        entityType: 'Loads',
        entityId: l.id,
        message: `รายการขึ้นรถวันที่ ${formatThaiDate(l.date)} ถูกตัดบิลเกินจำนวนขึ้นรถ (${formatKg(l.billedKg)} / ${formatKg(l.totalKg)})`,
      });
    }
  }

  for (const b of data.bills) {
    if (!b.legacy && b.loadId && !loadIds.has(b.loadId)) {
      issues.push({
        id: `bill-load-${b.id}`,
        severity: 'warning',
        entityType: 'Bills',
        entityId: b.id,
        message: `บิลเลขที่ ${b.billNo} อ้างอิงรายการขึ้นรถที่ไม่มีอยู่ (${b.loadId})`,
      });
    }
    if ((!b.legacy || b.productId) && !productIds.has(b.productId)) {
      issues.push({
        id: `bill-prod-${b.id}`,
        severity: 'error',
        entityType: 'Bills',
        entityId: b.id,
        message: `บิลเลขที่ ${b.billNo} อ้างอิงสินค้าที่ไม่มีอยู่ (${b.productId})`,
      });
    }
    if (b.customerId && !customerIds.has(b.customerId)) {
      issues.push({
        id: `bill-cust-${b.id}`,
        severity: 'warning',
        entityType: 'Bills',
        entityId: b.id,
        message: `บิลเลขที่ ${b.billNo} อ้างอิงลูกค้าที่ไม่มีอยู่ (${b.customerId})`,
      });
    }
  }

  const billsWithCol = computeBillsWithCollections(data.bills, data.collections);
  for (const b of billsWithCol) {
    if (b.paidAmount > b.totalAmount + 0.05) {
      issues.push({
        id: `bill-overpay-${b.id}`,
        severity: 'warning',
        entityType: 'Bills',
        entityId: b.id,
        message: `บิลเลขที่ ${b.billNo} มียอดเก็บเงินจริง (${formatBaht(b.paidAmount)}) สูงกว่ายอดบิล (${formatBaht(b.totalAmount)})`,
      });
    }
  }

  for (const c of data.collections) {
    if (c.billId && !billIds.has(c.billId)) {
      issues.push({
        id: `col-bill-${c.id}`,
        severity: 'warning',
        entityType: 'Collections',
        entityId: c.id,
        message: `รายการเก็บเงินวันที่ ${formatThaiDate(c.date)} อ้างอิงรหัสบิลที่ไม่มีอยู่ (${c.billId})`,
      });
    }
  }

  const stocks = computeStockSummaries(data.products, data.purchases, data.loads, data.claims);
  for (const s of stocks) {
    if (s.remainingKg < -EPS) {
      issues.push({
        id: `stock-neg-${s.productId}`,
        severity: 'error',
        entityType: 'Stock',
        entityId: s.productId,
        message: `สต็อก ${s.productName} ติดลบ (${formatKg(s.remainingKg)})`,
      });
    }
  }

  return issues;
}

// ===== V4 Formatting, Date Ranges, Notebook Stock Ledger, Sales/Profit, & Export Helpers =====

export const DAY_TH = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

export function money(n: number): string {
  return (
    Number(n || 0).toLocaleString('th-TH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + ' บาท'
  );
}

export function moneyShort(n: number): string {
  return Number(n || 0).toLocaleString('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function fmtNum(n: number): string {
  const v = Math.round((Number(n) || 0) * 1000) / 1000;
  return v.toLocaleString('th-TH', { maximumFractionDigits: 3 });
}

export function parseYMD(s: string): Date {
  const norm = tryParseDateISO(s);
  if (norm) {
    const [y, m, d] = norm.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const [y, m, d] = String(s || '').split('-').map(Number);
  return new Date(toCEYear(y) || new Date().getFullYear(), (m || 1) - 1, d || 1);
}

export function toYMD(d: Date): string {
  const y = toCEYear(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysISO(s: string, days: number): string {
  const d = parseYMD(s || getTodayISO());
  d.setDate(d.getDate() + days);
  return toYMD(d);
}

export function niceDate(s: string): string {
  if (!s) return '-';
  const norm = tryParseDateISO(s);
  if (!norm) return s;
  const [y, m, d] = norm.split('-').map(Number);
  return `${d}/${m}/${y + 543}`;
}

export type ReportRangeMode = 'day' | 'week' | 'month';

export interface ReportRange {
  start: string;
  end: string;
  days: string[];
  label: string;
  titleSuffix: string;
}

export function getReportRange(mode: ReportRangeMode, anchor?: string): ReportRange {
  const d = parseYMD(anchor || getTodayISO());
  if (Number.isNaN(d.getTime())) {
    const t = getTodayISO();
    return { start: t, end: t, days: [t], label: 'รายวัน', titleSuffix: 'รายวัน' };
  }
  if (mode === 'week') {
    const start = new Date(d);
    start.setDate(d.getDate() - d.getDay());
    const days: string[] = [];
    for (let i = 0; i < 7; i++) {
      const x = new Date(start);
      x.setDate(start.getDate() + i);
      days.push(toYMD(x));
    }
    return { start: days[0], end: days[6], days, label: 'รายสัปดาห์', titleSuffix: 'รายสัปดาห์' };
  }
  if (mode === 'month') {
    const y = d.getFullYear();
    const m = d.getMonth();
    const last = new Date(y, m + 1, 0).getDate();
    const days: string[] = [];
    for (let i = 1; i <= last; i++) {
      days.push(toYMD(new Date(y, m, i)));
    }
    return {
      start: days[0],
      end: days[days.length - 1],
      days,
      label: 'รายเดือน',
      titleSuffix: 'รายเดือน',
    };
  }
  const s = toYMD(d);
  return { start: s, end: s, days: [s], label: 'รายวัน', titleSuffix: 'รายวัน' };
}

export function avgCostKgAsOf(purchases: Purchase[], productId: string, asOf?: string): number {
  let kg = 0;
  let cost = 0;
  for (const r of purchases) {
    if (r.productId !== productId) continue;
    if (asOf && r.date > asOf) continue;
    kg += Number(r.totalKg || 0);
    cost += Number(r.totalAmount || 0);
  }
  return kg <= 0 ? 0 : cost / kg;
}

export interface NotebookLedgerRow {
  product: Product;
  open: number;
  buy: number;
  total: number;
  dayKg: number[];
  sold: number;
  waste: number;
  remain: number;
}

export function buildNotebookLedger(
  products: Product[],
  purchases: Purchase[],
  loads: Load[],
  claims: Claim[],
  range: ReportRange
): NotebookLedgerRow[] {
  const { start, end, days } = range;
  return products.map((p) => {
    let openRaw = 0;
    for (const r of purchases) if (r.productId === p.id && r.date < start) openRaw += Number(r.totalKg || 0);
    for (const r of loads) if (r.productId === p.id && r.date < start) openRaw -= Number(r.totalKg || 0);
    for (const r of claims) if (r.productId === p.id && r.deductStock && r.date < start) openRaw -= Number(r.weightKg || 0);
    const open = round3(openRaw);

    const buy = round3(
      purchases
        .filter((r) => r.productId === p.id && r.date >= start && r.date <= end)
        .reduce((s, r) => s + Number(r.totalKg || 0), 0)
    );
    const total = round3(open + buy);
    const dayKg = days.map((day) =>
      round3(
        loads
          .filter((r) => r.productId === p.id && r.date === day)
          .reduce((s, r) => s + Number(r.totalKg || 0), 0)
      )
    );
    const sold = round3(dayKg.reduce((s, n) => s + n, 0));
    const waste = round3(
      claims
        .filter((r) => r.productId === p.id && r.deductStock && r.date >= start && r.date <= end)
        .reduce((s, r) => s + Number(r.weightKg || 0), 0)
    );
    const remain = round3(total - sold - waste);
    return { product: p, open, buy, total, dayKg, sold, waste, remain };
  });
}

export interface V4SalesReportRow {
  product: Product;
  soldKg: number;
  costPerKg: number;
  avgSale: number;
  salesBaht: number;
  costBaht: number;
  profitBaht: number;
  billCount: number;
}

export function buildSalesReportRows(
  products: Product[],
  purchases: Purchase[],
  bills: Bill[],
  range: ReportRange
): V4SalesReportRow[] {
  const { start, end } = range;
  return products.map((p) => {
    const costPerKg = avgCostKgAsOf(purchases, p.id, end);
    const realBills = bills.filter(
      (b) => b.productId === p.id && b.date >= start && b.date <= end && !b.legacy
    );
    const soldKg = round3(realBills.reduce((s, b) => s + Number(b.weightKg || 0), 0));
    const salesBaht = realBills.reduce((s, b) => s + Number(b.totalAmount || 0), 0);
    const costBaht = soldKg * costPerKg;
    const profitBaht = salesBaht - costBaht;
    const avgSale = soldKg > 0 ? salesBaht / soldKg : 0;
    return {
      product: p,
      soldKg,
      costPerKg,
      avgSale,
      salesBaht,
      costBaht,
      profitBaht,
      billCount: realBills.length,
    };
  });
}

function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  return '"' + s.replace(/"/g, '""') + '"';
}

export function downloadCsvRows(rows: (string | number | boolean | null | undefined)[][], filename: string): void {
  const body =
    !rows.length
      ? '\ufeff(ไม่มีข้อมูล)\r\n'
      : '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const blob = new Blob([body], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      document.body.removeChild(a);
    } catch {
      // ignore
    }
    URL.revokeObjectURL(url);
  }, 2000);
}

export function downloadJsonFile(payload: unknown, filename: string): void {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      document.body.removeChild(a);
    } catch {
      // ignore
    }
    URL.revokeObjectURL(url);
  }, 2000);
}

