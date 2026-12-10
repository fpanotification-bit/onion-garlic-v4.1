export type MenuId =
  | 'dashboard'
  | 'stock'
  | 'purchases'
  | 'loads'
  | 'billing'
  | 'billTx'
  | 'collections'
  | 'expenses'
  | 'claims'
  | 'reports'
  | 'sales'
  | 'settings'
  | 'storage'
  | 'backup';

export interface Product {
  id: string;
  code: string;
  name: string;
  unitKg: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Supplier {
  id: string;
  code: string;
  name: string;
  phone: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface Customer {
  id: string;
  code: string;
  name: string;
  phone: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface Purchase {
  id: string;
  date: string; // YYYY-MM-DD
  productId: string;
  supplierId: string;
  qty: number;
  unitKg: number;
  totalKg: number;
  pricePerKg: number;
  totalAmount: number;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface Load {
  id: string;
  date: string; // YYYY-MM-DD
  loadType: string;
  productId: string;
  customerId: string;
  totalKg: number;
  vehicle: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface Bill {
  id: string;
  billNo: string;
  date: string; // YYYY-MM-DD
  loadId: string;
  productId: string;
  customerId: string;
  weightKg: number;
  pricePerKg: number;
  totalAmount: number;
  note: string;
  legacy: boolean;
  createdAt: string;
  updatedAt: string;
}

export type CollectionMethod = 'สด' | 'โอน' | 'เช็ค';
export type CollectionStatus = 'เก็บแล้ว' | 'ค้างเก็บ';

export interface Collection {
  id: string;
  date: string; // YYYY-MM-DD
  billId: string;
  billNo: string;
  billDate: string;
  customerId: string;
  productId: string;
  amount: number;
  method: CollectionMethod;
  status: CollectionStatus;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export type ClaimStatus = 'รอดำเนินการ' | 'ชดเชยแล้ว' | 'ไม่อนุมัติ';

export interface Claim {
  id: string;
  date: string; // YYYY-MM-DD
  productId: string;
  supplierId: string;
  weightKg: number;
  reason: string;
  claimAmount: number;
  status: ClaimStatus;
  deductStock: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface Expense {
  id: string;
  date: string; // YYYY-MM-DD
  category: string;
  amount: number;
  description: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  actorEmail: string;
  detailsJson: string;
}

export type CostMethod = 'UNSPECIFIED' | 'WEIGHTED_AVG' | 'CASH_FLOW';

export type ShopUserRole = 'owner' | 'staff';

export interface ShopUserSummary {
  id: string;
  username: string;
  displayName: string;
  role: ShopUserRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ShopUserRecord extends ShopUserSummary {
  passwordHash: string;
}

export interface ShopSettings {
  ownerEmail: string;
  expenseCategories: string[];
  loadTypes: string[];
  claimReasons: string[];
  sessionTimeoutMinutes: number;
  lastBackupDate: string;
  costMethod: CostMethod;
  users?: ShopUserSummary[];
}

export interface SheetTabDiagnostic {
  title: string;
  mappedTo: string;
  rowCount: number;
}

export interface ShopData {
  products: Product[];
  suppliers: Supplier[];
  customers: Customer[];
  purchases: Purchase[];
  loads: Load[];
  bills: Bill[];
  collections: Collection[];
  claims: Claim[];
  expenses: Expense[];
  auditLogs: AuditLogEntry[];
  settings: ShopSettings;
  spreadsheetId: string;
  spreadsheetUrl: string;
  spreadsheetTitle?: string;
  sheetTabsInfo?: SheetTabDiagnostic[];
  lastSyncedAt: string;
}

export interface StockSummary {
  productId: string;
  productName: string;
  productCode: string;
  unitKg: number;
  active: boolean;
  purchasedKg: number;
  loadedKg: number;
  claimedDeductKg: number;
  remainingKg: number;
}

export type LoadBillingStatus = 'รอตัดบิล' | 'ตัดบิลบางส่วน' | 'ตัดบิลครบ' | 'เกินจำนวน';

export interface LoadWithStatus extends Load {
  billedKg: number;
  remainingKg: number;
  status: LoadBillingStatus;
}

export type BillCollectionStatus = 'ยังไม่เก็บ' | 'เก็บบางส่วน' | 'เก็บครบแล้ว';

export interface BillWithCollection extends Bill {
  paidAmount: number;
  pendingPromiseAmount: number; // ค้างเก็บ (จดไว้ก่อน) - NOT counted as collected
  outstandingAmount: number;
  collectionStatus: BillCollectionStatus;
}

export interface BillGroupSummary {
  groupKey: string; // `${billNo}__${date}`
  billNo: string;
  date: string;
  customerId: string;
  items: BillWithCollection[];
  totalAmount: number;
  totalWeightKg: number;
  paidAmount: number;
  pendingPromiseAmount: number;
  outstandingAmount: number;
  collectionStatus: BillCollectionStatus;
}

export interface StockLedgerRow {
  id: string;
  date: string;
  createdAt: string;
  productId: string;
  productName: string;
  type: 'ซื้อเข้า' | 'ขึ้นรถ' | 'เคลมตัดสต็อก';
  refLabel: string;
  counterpartyName: string;
  inKg: number;
  outKg: number;
  claimKg: number;
  balanceKg: number;
  note: string;
}

export interface IntegrityIssue {
  id: string;
  severity: 'warning' | 'error';
  entityType: string;
  entityId: string;
  message: string;
}

export type DuplicatePolicy = 'skip' | 'update' | 'cancel';

export interface LegacyImportSummary {
  app: string;
  backupDate: string;
  counts: {
    products: number;
    suppliers: number;
    customers: number;
    purchases: number;
    loads: number;
    bills: number;
    collections: number;
    claims: number;
    expenses: number;
  };
  duplicateIds: string[];
  samples: {
    products: Product[];
    suppliers: Supplier[];
    customers: Customer[];
    purchases: Purchase[];
    loads: Load[];
    bills: Bill[];
    collections: Collection[];
    claims: Claim[];
    expenses: Expense[];
  };
  warnings: string[];
}

export interface LegacyImportResult {
  total: number;
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}
