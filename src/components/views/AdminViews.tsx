import React, { useMemo, useState } from 'react';
import type {
  DuplicatePolicy,
  LegacyImportResult,
  LegacyImportSummary,
  ShopData,
} from '../../types/shop';
import { api } from '../../services/apiClient';
import {
  coerceDateInputValue,
  computeBillsWithCollections,
  computeLoadsWithStatus,
  downloadCsvRows,
  downloadJsonFile,
  findIntegrityIssues,
  formatThaiDateTime,
  getTodayISO,
  niceDate,
  normalizeDateISO,
  parseYMD,
  toYMD,
} from '../../utils/calculations';
import { ConfirmModal, type ToastMessage } from '../ui/CommonUI';

/* ===== SettingsView (ตั้งค่าข้อมูล) ===== */
interface SettingsViewProps {
  data: ShopData;
  currentEmail?: string;
  onSwitchGmail?: () => void;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  data,
  currentEmail,
  onSwitchGmail,
  onRefresh,
  notify,
}) => {
  // Product form
  const [prodName, setProdName] = useState('');
  const [prodUnitKg, setProdUnitKg] = useState('10');

  // Supplier form
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supNote, setSupNote] = useState('');

  // Customer form
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custNote, setCustNote] = useState('');

  // Owner / Category settings
  const [expCats, setExpCats] = useState(data.settings.expenseCategories.join(', '));
  const [claimReasons, setClaimReasons] = useState(data.settings.claimReasons.join(', '));

  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    type: 'product' | 'supplier' | 'customer';
    id: string;
    name: string;
  } | null>(null);

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const uKg = Number(prodUnitKg);
    if (!prodName.trim() || !Number.isFinite(uKg) || uKg <= 0) {
      notify('error', 'กรุณากรอกชื่อสินค้าและกก.ต่อหน่วยให้ถูกต้อง');
      return;
    }
    setBusy(true);
    try {
      await api.createProduct({
        name: prodName.trim(),
        code: `P-${data.products.length + 1}`,
        unitKg: uKg,
        active: true,
      });
      setProdName('');
      setProdUnitKg('10');
      notify('success', 'เพิ่มสินค้าเรียบร้อยแล้ว');
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'เพิ่มสินค้าไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleAddSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supName.trim()) return;
    setBusy(true);
    try {
      await api.createSupplier({
        name: supName.trim(),
        code: `S-${data.suppliers.length + 1}`,
        phone: supPhone.trim(),
        note: supNote.trim(),
      });
      setSupName('');
      setSupPhone('');
      setSupNote('');
      notify('success', 'เพิ่ม Supplier เรียบร้อยแล้ว');
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'เพิ่ม Supplier ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!custName.trim()) return;
    setBusy(true);
    try {
      await api.createCustomer({
        name: custName.trim(),
        code: `C-${data.customers.length + 1}`,
        phone: custPhone.trim(),
        note: custNote.trim(),
      });
      setCustName('');
      setCustPhone('');
      setCustNote('');
      notify('success', 'เพิ่มลูกค้าเรียบร้อยแล้ว');
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'เพิ่มลูกค้าไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const requestDelete = (type: 'product' | 'supplier' | 'customer', id: string, name: string) => {
    if (
      type === 'product' &&
      [...data.purchases, ...data.loads, ...data.bills, ...data.claims].some(
        (x) => x.productId === id
      )
    ) {
      notify('error', 'ลบไม่ได้ มีประวัติอ้างอิงสินค้านี้แล้ว');
      return;
    }
    if (
      type === 'supplier' &&
      [...data.purchases, ...data.claims].some((x) => x.supplierId === id)
    ) {
      notify('error', 'ลบไม่ได้ มีประวัติอ้างอิง Supplier นี้แล้ว');
      return;
    }
    if (
      type === 'customer' &&
      [...data.loads, ...data.bills, ...data.collections].some((x) => x.customerId === id)
    ) {
      notify('error', 'ลบไม่ได้ มีประวัติอ้างอิงลูกค้านี้แล้ว');
      return;
    }
    setDeleteTarget({ type, id, name });
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      if (deleteTarget.type === 'product') await api.deleteProduct(deleteTarget.id);
      else if (deleteTarget.type === 'supplier') await api.deleteSupplier(deleteTarget.id);
      else await api.deleteCustomer(deleteTarget.id);
      notify('success', `ลบ ${deleteTarget.name} เรียบร้อยแล้ว`);
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSystemLists = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextExp = expCats
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const nextClaims = claimReasons
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setBusy(true);
    try {
      await api.updateSettings({
        expenseCategories: nextExp,
        claimReasons: nextClaims,
      });
      notify('success', 'บันทึกหมวดหมู่เรียบร้อยแล้ว');
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="mini-grid">
        <div className="panel">
          <h2>สินค้า</h2>
          <form className="form-grid" onSubmit={handleAddProduct}>
            <div className="field">
              <label>ชื่อสินค้า *</label>
              <input
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>กก. ต่อหน่วยเริ่มต้น</label>
              <input
                type="number"
                min="0.001"
                step="0.001"
                value={prodUnitKg}
                onChange={(e) => setProdUnitKg(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="v4-btn" disabled={busy}>
              เพิ่มสินค้า
            </button>
          </form>
          <div style={{ marginTop: 14 }}>
            {data.products.length === 0 ? (
              <div className="muted">ยังไม่มีข้อมูล</div>
            ) : (
              <div className="table-wrap">
                <table className="v4-table compact-min">
                  <tbody>
                    {data.products.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <b>{p.name}</b>
                          <div className="muted">{Number(p.unitKg || 10)} กก./หน่วย</div>
                        </td>
                        <td className="right">
                          <button
                            type="button"
                            className="v4-btn danger small"
                            onClick={() => requestDelete('product', p.id, p.name)}
                          >
                            ลบ
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="panel">
          <h2>Supplier</h2>
          <form className="form-grid" onSubmit={handleAddSupplier}>
            <div className="field">
              <label>ชื่อ *</label>
              <input
                value={supName}
                onChange={(e) => setSupName(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>โทร</label>
              <input value={supPhone} onChange={(e) => setSupPhone(e.target.value)} />
            </div>
            <div className="field">
              <label>หมายเหตุ</label>
              <input value={supNote} onChange={(e) => setSupNote(e.target.value)} />
            </div>
            <button type="submit" className="v4-btn" disabled={busy}>
              เพิ่ม Supplier
            </button>
          </form>
          <div style={{ marginTop: 14 }}>
            {data.suppliers.length === 0 ? (
              <div className="muted">ยังไม่มีข้อมูล</div>
            ) : (
              <div className="table-wrap">
                <table className="v4-table compact-min">
                  <tbody>
                    {data.suppliers.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <b>{s.name}</b>
                          <div className="muted">
                            {s.phone} {s.note}
                          </div>
                        </td>
                        <td className="right">
                          <button
                            type="button"
                            className="v4-btn danger small"
                            onClick={() => requestDelete('supplier', s.id, s.name)}
                          >
                            ลบ
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="panel">
          <h2>ลูกค้า</h2>
          <form className="form-grid" onSubmit={handleAddCustomer}>
            <div className="field">
              <label>ชื่อ *</label>
              <input
                value={custName}
                onChange={(e) => setCustName(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>โทร</label>
              <input value={custPhone} onChange={(e) => setCustPhone(e.target.value)} />
            </div>
            <div className="field">
              <label>หมายเหตุ</label>
              <input value={custNote} onChange={(e) => setCustNote(e.target.value)} />
            </div>
            <button type="submit" className="v4-btn" disabled={busy}>
              เพิ่มลูกค้า
            </button>
          </form>
          <div style={{ marginTop: 14 }}>
            {data.customers.length === 0 ? (
              <div className="muted">ยังไม่มีข้อมูล</div>
            ) : (
              <div className="table-wrap">
                <table className="v4-table compact-min">
                  <tbody>
                    {data.customers.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <b>{c.name}</b>
                          <div className="muted">
                            {c.phone} {c.note}
                          </div>
                        </td>
                        <td className="right">
                          <button
                            type="button"
                            className="v4-btn danger small"
                            onClick={() => requestDelete('customer', c.id, c.name)}
                          >
                            ลบ
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="grid2" style={{ marginTop: 16 }}>
        <div className="panel">
          <h2>หมวดค่าใช้จ่าย &amp; สาเหตุเคลม</h2>
          <form className="form-grid" onSubmit={handleSaveSystemLists}>
            <div className="field">
              <label>หมวดค่าใช้จ่าย (คั่นด้วย ,)</label>
              <textarea value={expCats} onChange={(e) => setExpCats(e.target.value)} />
            </div>
            <div className="field">
              <label>สาเหตุเคลม (คั่นด้วย ,)</label>
              <textarea value={claimReasons} onChange={(e) => setClaimReasons(e.target.value)} />
            </div>
            <div className="form-actions">
              <button type="submit" className="v4-btn" disabled={busy}>
                บันทึกหมวดหมู่
              </button>
            </div>
          </form>
        </div>

        <div className="panel">
          <h2>บัญชี Gmail ที่เชื่อมต่อ</h2>
          <div className="notice">
            เข้าสู่ระบบด้วยอีเมล Gmail โดยตรง (ไม่กำหนดอีเมลเจ้าของร้าน)
          </div>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label>บัญชี Gmail ที่กำลังใช้งาน</label>
              <input value={currentEmail || data.settings.ownerEmail || '-'} readOnly />
            </div>
            <p className="muted" style={{ margin: 0 }}>
              บัญชี Gmail ใดก็ได้ที่ได้รับสิทธิ์เข้าถึงไฟล์ Google Sheets นี้สามารถเข้าสู่ระบบและใช้งานได้ทันที
            </p>
            {onSwitchGmail && (
              <div className="form-actions">
                <button type="button" className="v4-btn secondary" onClick={onSwitchGmail}>
                  เปลี่ยนบัญชี Gmail ที่เชื่อมต่อ
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="ยืนยันลบข้อมูล"
        message={`ต้องการลบ "${deleteTarget?.name || ''}" ใช่หรือไม่?`}
        confirmLabel="ลบข้อมูล"
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
};

/* ===== DataManagementView (จัดการพื้นที่ข้อมูล & Google Sheets) ===== */
interface DataManagementViewProps {
  data: ShopData;
  onRefresh: () => Promise<void>;
  onGoBackup: () => void;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const DataManagementView: React.FC<DataManagementViewProps> = ({
  data,
  onRefresh,
  onGoBackup,
  notify,
}) => {
  const [newSheetId, setNewSheetId] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [repairDate, setRepairDate] = useState(getTodayISO());
  const [repairConfirmOpen, setRepairConfirmOpen] = useState(false);
  const [repairingDates, setRepairingDates] = useState(false);

  const oldYearSummary = useMemo(() => {
    const purchases = data.purchases.filter((x) => (x.date || '') < '2010-01-01');
    const loads = data.loads.filter((x) => (x.date || '') < '2010-01-01');
    const bills = data.bills.filter((x) => (x.date || '') < '2010-01-01');
    const collections = data.collections.filter((x) => (x.date || '') < '2010-01-01');
    const claims = data.claims.filter((x) => (x.date || '') < '2010-01-01');
    const expenses = data.expenses.filter((x) => (x.date || '') < '2010-01-01');
    const total =
      purchases.length +
      loads.length +
      bills.length +
      collections.length +
      claims.length +
      expenses.length;
    return { purchases, loads, bills, collections, claims, expenses, total };
  }, [data]);

  // Purge old history state (matches V4)
  const defaultPurgeDate = useMemo(() => {
    const d = parseYMD(getTodayISO());
    d.setMonth(d.getMonth() - 6);
    return toYMD(d);
  }, []);
  const [purgeBeforeDate, setPurgeBeforeDate] = useState(defaultPurgeDate);
  const [purgeTypes, setPurgeTypes] = useState<string[]>([
    'purchases',
    'loads',
    'bills',
    'collections',
    'claims',
    'expenses',
  ]);
  const [purgePreviewText, setPurgePreviewText] = useState<string | null>(null);
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState(false);
  const [purging, setPurging] = useState(false);

  const issues = useMemo(() => findIntegrityIssues(data), [data]);

  const parts = useMemo(() => {
    const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
    const byteSize = (obj: unknown) => {
      const s = JSON.stringify(obj || []);
      return encoder ? encoder.encode(s).length : s.length * 2;
    };
    return [
      { id: 'products', label: 'สินค้า (master)', count: data.products.length, size: byteSize(data.products) },
      { id: 'suppliers', label: 'Supplier (master)', count: data.suppliers.length, size: byteSize(data.suppliers) },
      { id: 'customers', label: 'ลูกค้า (master)', count: data.customers.length, size: byteSize(data.customers) },
      { id: 'purchases', label: 'บันทึกซื้อ', count: data.purchases.length, size: byteSize(data.purchases) },
      { id: 'loads', label: 'ขึ้นรถ', count: data.loads.length, size: byteSize(data.loads) },
      { id: 'bills', label: 'บิล', count: data.bills.length, size: byteSize(data.bills) },
      { id: 'collections', label: 'เก็บเงิน', count: data.collections.length, size: byteSize(data.collections) },
      { id: 'claims', label: 'เคลม', count: data.claims.length, size: byteSize(data.claims) },
      { id: 'expenses', label: 'ค่าใช้จ่ายอื่นๆ', count: data.expenses.length, size: byteSize(data.expenses) },
    ].sort((a, b) => b.size - a.size);
  }, [data]);

  const totalBytes = parts.reduce((s, p) => s + p.size, 0);
  const maxPart = Math.max(1, ...parts.map((p) => p.size));
  const fmtBytes = (n: number) =>
    n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;

  const computePurgePlan = () => {
    const billsWithCol = computeBillsWithCollections(data.bills, data.collections);
    const loadsWithStatus = computeLoadsWithStatus(data.loads, data.bills);
    const plan = {
      purchases: [] as typeof data.purchases,
      loads: [] as typeof loadsWithStatus,
      bills: [] as typeof billsWithCol,
      collections: [] as typeof data.collections,
      claims: [] as typeof data.claims,
      expenses: [] as typeof data.expenses,
      skippedLoads: 0,
      skippedBills: 0,
    };
    if (!purgeBeforeDate) return plan;
    if (purgeTypes.includes('collections')) {
      plan.collections = data.collections.filter((c) => (c.date || '') < purgeBeforeDate);
    }
    if (purgeTypes.includes('claims')) {
      plan.claims = data.claims.filter((c) => (c.date || '') < purgeBeforeDate);
    }
    if (purgeTypes.includes('expenses')) {
      plan.expenses = data.expenses.filter((c) => (c.date || '') < purgeBeforeDate);
    }
    if (purgeTypes.includes('bills')) {
      plan.bills = billsWithCol.filter((b) => {
        if ((b.date || '') >= purgeBeforeDate) return false;
        if (b.totalAmount > 0 && b.collectionStatus !== 'เก็บครบแล้ว') {
          plan.skippedBills++;
          return false;
        }
        return true;
      });
    }
    const willRemoveBillIds = new Set(plan.bills.map((b) => b.id));
    if (purgeTypes.includes('loads')) {
      plan.loads = loadsWithStatus.filter((l) => {
        if ((l.date || '') >= purgeBeforeDate) return false;
        const relBills = data.bills.filter((b) => b.loadId === l.id);
        if (relBills.some((b) => !willRemoveBillIds.has(b.id))) {
          plan.skippedLoads++;
          return false;
        }
        if (l.remainingKg > 0.0005) {
          plan.skippedLoads++;
          return false;
        }
        return true;
      });
    }
    if (purgeTypes.includes('purchases')) {
      plan.purchases = data.purchases.filter((p) => (p.date || '') < purgeBeforeDate);
    }
    return plan;
  };

  const handlePreviewPurge = () => {
    if (!purgeBeforeDate) {
      setPurgePreviewText('กรุณาเลือกวันที่ก่อน');
      return;
    }
    if (purgeTypes.length === 0) {
      setPurgePreviewText('กรุณาเลือกอย่างน้อย 1 ประเภท');
      return;
    }
    const plan = computePurgePlan();
    setPurgePreviewText(
      `จะลบก่อน ${niceDate(purgeBeforeDate)} · ซื้อ: ${plan.purchases.length} · ขึ้นรถ: ${plan.loads.length}${plan.skippedLoads ? ` (ข้าม ${plan.skippedLoads})` : ''} · บิล: ${plan.bills.length}${plan.skippedBills ? ` (ข้าม ${plan.skippedBills})` : ''} · เก็บเงิน: ${plan.collections.length} · เคลม: ${plan.claims.length} · ค่าใช้จ่าย: ${plan.expenses.length}`
    );
  };

  const handleRunPurge = async () => {
    const plan = computePurgePlan();
    const total =
      plan.purchases.length +
      plan.loads.length +
      plan.bills.length +
      plan.collections.length +
      plan.claims.length +
      plan.expenses.length;
    if (total === 0) {
      setPurgeConfirmOpen(false);
      notify('info', 'ไม่มีรายการที่ลบได้');
      return;
    }
    setPurging(true);
    try {
      // Delete collections first, then bills, then loads, then purchases/claims/expenses
      for (const c of plan.collections) await api.deleteCollection(c.id);
      if (purgeTypes.includes('bills')) {
        const deletedCols = new Set(plan.collections.map((c) => c.id));
        for (const b of plan.bills) {
          for (const relCol of data.collections.filter(
            (c) => c.billId === b.id && !deletedCols.has(c.id)
          )) {
            await api.deleteCollection(relCol.id);
          }
          await api.deleteBill(b.id);
        }
      }
      for (const l of plan.loads) await api.deleteLoad(l.id);
      for (const p of plan.purchases) await api.deletePurchase(p.id);
      for (const cl of plan.claims) await api.deleteClaim(cl.id);
      for (const ex of plan.expenses) await api.deleteExpense(ex.id);

      setPurgeConfirmOpen(false);
      setPurgePreviewText(null);
      notify('success', `ล้างประวัติเก่าเรียบร้อย ${total} รายการ`);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ล้างประวัติเก่าไม่สำเร็จ');
    } finally {
      setPurging(false);
    }
  };

  const handleConnectSheet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSheetId.trim()) return;
    setConnecting(true);
    try {
      await api.connectSpreadsheet(newSheetId.trim());
      setNewSheetId('');
      notify('success', 'เชื่อมต่อ Google Sheet ใหม่เรียบร้อยแล้ว');
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'เชื่อมต่อ Google Sheet ไม่สำเร็จ');
    } finally {
      setConnecting(false);
    }
  };

  const handleRunDateRepair = async () => {
    if (oldYearSummary.total === 0) return;
    const targetDate = normalizeDateISO(repairDate);
    setRepairingDates(true);
    try {
      for (const x of oldYearSummary.purchases) await api.updatePurchase(x.id, { date: targetDate });
      for (const x of oldYearSummary.loads) await api.updateLoad(x.id, { date: targetDate });
      for (const x of oldYearSummary.bills) await api.updateBill(x.id, { date: targetDate });
      for (const x of oldYearSummary.collections) await api.updateCollection(x.id, { date: targetDate });
      for (const x of oldYearSummary.claims) await api.updateClaim(x.id, { date: targetDate });
      for (const x of oldYearSummary.expenses) await api.updateExpense(x.id, { date: targetDate });
      setRepairConfirmOpen(false);
      notify(
        'success',
        `อัปเดตวันที่เป็น ${niceDate(targetDate)} เรียบร้อย ${oldYearSummary.total} รายการบน Google Sheets`
      );
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'อัปเดตวันที่ไม่สำเร็จ');
    } finally {
      setRepairingDates(false);
    }
  };

  const planNow = computePurgePlan();
  const planTotal =
    planNow.purchases.length +
    planNow.loads.length +
    planNow.bills.length +
    planNow.collections.length +
    planNow.claims.length +
    planNow.expenses.length;

  return (
    <div>
      <div className="notice">
        บันทึกและอ่านข้อมูลออนไลน์ 100% บน <b>Google Sheets</b> โดยตรง (ไม่พักหรือเก็บข้อมูลไว้ที่เครื่อง) · ไม่จำกัด 5MB แบบเบราว์เซอร์ · แนะนำสำรอง JSON เป็นประจำ
      </div>

      <div className="panel">
        <div className="section-head">
          <h2>สถานะการเชื่อมต่อ Google Sheets</h2>
          <div className="quick-actions">
            <button type="button" className="v4-btn secondary small" onClick={onRefresh}>
              รีเฟรช
            </button>
            <button type="button" className="v4-btn secondary small" onClick={onGoBackup}>
              ไปหน้าสำรอง JSON
            </button>
            {data.spreadsheetUrl && (
              <a
                href={data.spreadsheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="v4-btn small"
                style={{ textDecoration: 'none' }}
              >
                เปิด Google Sheet
              </a>
            )}
          </div>
        </div>

        <div className="cards" style={{ marginTop: 0 }}>
          <div className="card">
            <div className="stat-label">Spreadsheet ID</div>
            {data.spreadsheetTitle && (
              <div style={{ fontWeight: 650, marginTop: 4 }}>{data.spreadsheetTitle}</div>
            )}
            <div className="muted" style={{ wordBreak: 'break-all', marginTop: 4 }}>
              <b>{data.spreadsheetId || '-'}</b>
            </div>
          </div>
          <div className="card">
            <div className="stat-label">ขนาดข้อมูลรวม</div>
            <div className="stat" style={{ fontSize: 22 }}>
              {fmtBytes(totalBytes)}
            </div>
            <div className="stat-sub">ซิงก์ล่าสุด {formatThaiDateTime(data.lastSyncedAt)}</div>
          </div>
          <div className="card">
            <div className="stat-label">ธุรกรรมทั้งหมด</div>
            <div className="stat" style={{ fontSize: 22 }}>
              {data.purchases.length +
                data.loads.length +
                data.bills.length +
                data.collections.length +
                data.claims.length +
                data.expenses.length}
            </div>
          </div>
          <div className="card">
            <div className="stat-label">สถานะความถูกต้อง</div>
            <div className="stat" style={{ fontSize: 18 }}>
              {issues.length === 0 ? (
                <span className="pill">ปกติ</span>
              ) : (
                <span className="pill warn">พบ {issues.length} รายการ</span>
              )}
            </div>
          </div>
        </div>

        <form className="toolbar" onSubmit={handleConnectSheet} style={{ marginTop: 12 }}>
          <input
            placeholder="ระบุ Google Spreadsheet ID ใหม่ (ถ้าต้องการเปลี่ยนไฟล์)"
            style={{ minWidth: 320, flex: 1 }}
            value={newSheetId}
            onChange={(e) => setNewSheetId(e.target.value)}
          />
          <button type="submit" className="v4-btn secondary" disabled={connecting}>
            {connecting ? 'กำลังเชื่อมต่อ...' : 'เปลี่ยน Spreadsheet'}
          </button>
        </form>

        {data.sheetTabsInfo && data.sheetTabsInfo.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div className="section-head" style={{ marginBottom: 8 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>แท็บที่พบใน Google Sheet</h2>
              <span className="pill">{data.sheetTabsInfo.length} แท็บ</span>
            </div>
            <div className="table-wrap">
              <table className="v4-table">
                <thead>
                  <tr>
                    <th>ชื่อแท็บในไฟล์</th>
                    <th>เชื่อมกับตาราง</th>
                    <th className="right">จำนวนแถวข้อมูล</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sheetTabsInfo.map((tab) => (
                    <tr key={tab.title}>
                      <td>
                        <b>{tab.title}</b>
                      </td>
                      <td>
                        {tab.mappedTo === 'ไม่ตรงกับแท็บมาตรฐาน' ? (
                          <span className="pill warn">{tab.mappedTo}</span>
                        ) : tab.mappedTo === 'JSON Backup' ||
                          tab.mappedTo.includes('ตรวจพบอัตโนมัติ') ? (
                          <span className="pill blue">{tab.mappedTo}</span>
                        ) : (
                          <span className="pill">{tab.mappedTo}</span>
                        )}
                      </td>
                      <td className="right">{tab.rowCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {oldYearSummary.total > 0 && (
          <div className="notice warn" style={{ marginTop: 14 }}>
            <div>
              พบ <b>{oldYearSummary.total}</b> รายการใน Google Sheets ที่วันที่เป็นปีเก่าก่อน 2553
              (เช่น <b>1/1/2543</b> จากยอดสต็อกยกมาอัตโนมัติ: ซื้อ {oldYearSummary.purchases.length} · ขึ้นรถ{' '}
              {oldYearSummary.loads.length} · บิล {oldYearSummary.bills.length} · เก็บเงิน{' '}
              {oldYearSummary.collections.length} · เคลม {oldYearSummary.claims.length} · ค่าใช้จ่าย{' '}
              {oldYearSummary.expenses.length})
            </div>
            <div className="toolbar" style={{ marginTop: 8, marginBottom: 0 }}>
              <input
                type="date"
                value={repairDate}
                onChange={(e) => setRepairDate(coerceDateInputValue(e.target.value))}
              />
              <span className="muted">({niceDate(normalizeDateISO(repairDate))} พ.ศ.)</span>
              <button
                type="button"
                className="v4-btn small"
                disabled={repairingDates}
                onClick={() => setRepairConfirmOpen(true)}
              >
                {repairingDates
                  ? 'กำลังอัปเดต...'
                  : `แก้ปีรายการเก่าทั้งหมด (${oldYearSummary.total} รายการ) บน Google Sheets`}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="grid2">
        <div className="panel">
          <h2>ล้างประวัติเก่า</h2>
          <div className="notice warn">
            ลบรายการที่ <b>เก่ากว่า</b> วันที่ที่เลือก · ไม่ลบข้อมูลหลัก (สินค้า / Supplier / ลูกค้า)
          </div>
          <div className="form-grid">
            <div className="field">
              <label>ลบรายการที่เก่ากว่าวันที่ *</label>
              <input
                type="date"
                value={purgeBeforeDate}
                onChange={(e) => setPurgeBeforeDate(coerceDateInputValue(e.target.value))}
              />
            </div>
            <div className="check-list">
              {[
                { key: 'purchases', label: 'บันทึกซื้อ' },
                { key: 'loads', label: 'ขึ้นรถ' },
                { key: 'bills', label: 'บิลที่เก็บเงินครบแล้ว' },
                { key: 'collections', label: 'ประวัติเก็บเงิน' },
                { key: 'claims', label: 'เคลม' },
                { key: 'expenses', label: 'ค่าใช้จ่ายอื่นๆ' },
              ].map((opt) => (
                <label key={opt.key}>
                  <input
                    type="checkbox"
                    checked={purgeTypes.includes(opt.key)}
                    onChange={() =>
                      setPurgeTypes((prev) =>
                        prev.includes(opt.key)
                          ? prev.filter((k) => k !== opt.key)
                          : [...prev, opt.key]
                      )
                    }
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
            <div className="form-actions">
              <button type="button" className="v4-btn" onClick={handlePreviewPurge}>
                ดูจำนวนที่จะลบ
              </button>
              <button
                type="button"
                className="v4-btn danger"
                onClick={() => {
                  if (!purgeBeforeDate || purgeTypes.length === 0) {
                    notify('warning', 'กรุณาเลือกวันที่และประเภทที่จะลบ');
                    return;
                  }
                  if (planTotal <= 0) {
                    handlePreviewPurge();
                    notify('info', 'ไม่มีรายการที่เข้าเงื่อนไขลบ');
                    return;
                  }
                  setPurgeConfirmOpen(true);
                }}
              >
                ล้างประวัติเก่า
              </button>
            </div>
            {purgePreviewText && <div className="muted">{purgePreviewText}</div>}
          </div>
        </div>

        <div className="panel">
          <h2>ตรวจสอบความถูกต้อง &amp; รายละเอียดแต่ละแท็บ</h2>
          {issues.length > 0 && (
            <div className="notice warn" style={{ marginBottom: 12 }}>
              <b>พบรายการควรตรวจสอบ ({issues.length}):</b>
              <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                {issues.slice(0, 6).map((iss) => (
                  <li key={iss.id}>{iss.message}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="storage-breakdown">
            {parts.map((p) => (
              <div key={p.id} className="storage-row">
                <div>
                  <b>{p.label}</b>
                  <div className="muted">{p.count} รายการ</div>
                </div>
                <div className="bar-mini">
                  <span style={{ width: `${Math.round((p.size / maxPart) * 100)}%` }} />
                </div>
                <div className="right">
                  <b>{fmtBytes(p.size)}</b>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="section-head">
          <h2>ประวัติการใช้งานล่าสุด (Audit Log)</h2>
          <span className="pill">{data.auditLogs.length} รายการ</span>
        </div>
        {data.auditLogs.length === 0 ? (
          <div className="empty">ยังไม่มีประวัติการแก้ไข</div>
        ) : (
          <div className="table-wrap">
            <table className="v4-table">
              <thead>
                <tr>
                  <th>เวลา</th>
                  <th>ผู้ใช้งาน</th>
                  <th>การทำงาน</th>
                  <th>ตาราง</th>
                  <th>รายละเอียด</th>
                </tr>
              </thead>
              <tbody>
                {[...data.auditLogs]
                  .slice(-40)
                  .reverse()
                  .map((log) => (
                    <tr key={log.id}>
                      <td className="muted">{formatThaiDateTime(log.timestamp)}</td>
                      <td>{log.actorEmail}</td>
                      <td>
                        <span className="pill blue">{log.action}</span>
                      </td>
                      <td>{log.entityType}</td>
                      <td>{log.summary}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={purgeConfirmOpen}
        title="ยืนยันล้างประวัติเก่า"
        message={`คุณสำรอง JSON แล้วหรือยัง?\nระบบจะลบข้อมูลเก่ากว่า ${niceDate(purgeBeforeDate)} จำนวน ${planTotal} รายการออกจาก Google Sheets`}
        confirmLabel="ยืนยันลบประวัติเก่า"
        variant="danger"
        busy={purging}
        onCancel={() => setPurgeConfirmOpen(false)}
        onConfirm={handleRunPurge}
      />

      <ConfirmModal
        open={repairConfirmOpen}
        title="ยืนยันอัปเดตวันที่รายการปีเก่าบน Google Sheets"
        message={`ต้องการเปลี่ยนวันที่ของรายการปีเก่าก่อน 2553 (${oldYearSummary.total} รายการ) เป็นวันที่ ${niceDate(normalizeDateISO(repairDate))} บน Google Sheets ใช่หรือไม่?`}
        confirmLabel="ยืนยันอัปเดต"
        variant="warning"
        busy={repairingDates}
        onCancel={() => setRepairConfirmOpen(false)}
        onConfirm={handleRunDateRepair}
      />
    </div>
  );
};

/* ===== BackupRestoreView (สำรองและกู้คืนข้อมูล) ===== */
interface BackupRestoreViewProps {
  data: ShopData;
  onRefresh: () => Promise<void>;
  onGoStorage: () => void;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const BackupRestoreView: React.FC<BackupRestoreViewProps> = ({
  data,
  onRefresh,
  onGoStorage,
  notify,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [parsedPayload, setParsedPayload] = useState<unknown>(null);
  const [previewSummary, setPreviewSummary] = useState<LegacyImportSummary | null>(null);
  const [duplicatePolicy, setDuplicatePolicy] = useState<DuplicatePolicy>('skip');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<LegacyImportResult | null>(null);

  const handleBackupJson = () => {
    const payload = {
      products: data.products,
      suppliers: data.suppliers,
      customers: data.customers,
      purchases: data.purchases,
      loads: data.loads,
      bills: data.bills,
      collections: data.collections,
      claims: data.claims,
      expenses: data.expenses,
      backupDate: new Date().toISOString(),
      app: 'onion-garlic-shop-v2',
    };
    downloadJsonFile(payload, `onion-garlic-backup-${getTodayISO()}.json`);
    notify('success', 'ดาวน์โหลดไฟล์สำรอง JSON เรียบร้อยแล้ว');
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    setImportResult(null);
    setPreviewSummary(null);
    setParsedPayload(null);
    if (!file) return;

    try {
      const text = await file.text();
      const raw = JSON.parse(text) as Record<string, unknown>;
      for (const k of ['products', 'suppliers', 'customers', 'purchases', 'claims']) {
        if (!Array.isArray(raw[k])) {
          throw new Error(`ไม่พบข้อมูลหมวด ${k} ในไฟล์ JSON`);
        }
      }
      const normalized = {
        products: Array.isArray(raw.products) ? (raw.products as unknown[]) : [],
        suppliers: Array.isArray(raw.suppliers) ? (raw.suppliers as unknown[]) : [],
        customers: Array.isArray(raw.customers) ? (raw.customers as unknown[]) : [],
        purchases: Array.isArray(raw.purchases) ? (raw.purchases as unknown[]) : [],
        loads: Array.isArray(raw.loads) ? (raw.loads as unknown[]) : [],
        bills: Array.isArray(raw.bills) ? (raw.bills as unknown[]) : [],
        collections: Array.isArray(raw.collections) ? (raw.collections as unknown[]) : [],
        claims: Array.isArray(raw.claims) ? (raw.claims as unknown[]) : [],
        expenses: Array.isArray(raw.expenses) ? (raw.expenses as unknown[]) : [],
      };

      const existingIds = new Set([
        ...data.products.map((x) => x.id),
        ...data.suppliers.map((x) => x.id),
        ...data.customers.map((x) => x.id),
        ...data.purchases.map((x) => x.id),
        ...data.loads.map((x) => x.id),
        ...data.bills.map((x) => x.id),
        ...data.collections.map((x) => x.id),
        ...data.claims.map((x) => x.id),
        ...data.expenses.map((x) => x.id),
      ]);

      const dupIds: string[] = [];
      for (const list of Object.values(normalized)) {
        for (const item of list as { id?: string }[]) {
          if (item?.id && existingIds.has(item.id)) {
            dupIds.push(item.id);
          }
        }
      }

      setParsedPayload(raw);
      setPreviewSummary({
        app: String(raw.app || 'onion-garlic-shop'),
        backupDate: String(raw.backupDate || ''),
        counts: {
          products: normalized.products.length,
          suppliers: normalized.suppliers.length,
          customers: normalized.customers.length,
          purchases: normalized.purchases.length,
          loads: normalized.loads.length,
          bills: normalized.bills.length,
          collections: normalized.collections.length,
          claims: normalized.claims.length,
          expenses: normalized.expenses.length,
        },
        duplicateIds: dupIds,
        samples: {
          products: [],
          suppliers: [],
          customers: [],
          purchases: [],
          loads: [],
          bills: [],
          collections: [],
          claims: [],
          expenses: [],
        },
        warnings: [],
      });
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ไฟล์ JSON ไม่ถูกต้อง');
    }
  };

  const handleImport = async () => {
    if (!parsedPayload) {
      notify('warning', 'กรุณาเลือกไฟล์ JSON ก่อน');
      return;
    }
    setImporting(true);
    try {
      const res = await api.importLegacyJson(parsedPayload, duplicatePolicy);
      setImportResult(res);
      notify('success', `นำเข้าข้อมูลสู่ Google Sheets สำเร็จ ${res.imported} รายการ`);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'นำเข้าข้อมูลไม่สำเร็จ');
    } finally {
      setImporting(false);
    }
  };

  const exportQuickCsv = (type: 'purchases' | 'loads' | 'bills' | 'collections' | 'expenses' | 'claims') => {
    const prodMap = new Map(data.products.map((p) => [p.id, p.name]));
    const supMap = new Map(data.suppliers.map((s) => [s.id, s.name]));
    const custMap = new Map(data.customers.map((c) => [c.id, c.name]));

    if (type === 'purchases') {
      downloadCsvRows(
        [
          ['วันที่', 'สินค้า', 'Supplier', 'จำนวน', 'กก.', 'ต้นทุน/กก.', 'ยอดรวม', 'หมายเหตุ'],
          ...data.purchases.map((r) => [
            r.date,
            prodMap.get(r.productId) || '',
            supMap.get(r.supplierId) || '',
            r.qty,
            r.totalKg,
            r.pricePerKg,
            r.totalAmount,
            r.note,
          ]),
        ],
        `purchases-${getTodayISO()}.csv`
      );
    } else if (type === 'loads') {
      downloadCsvRows(
        [
          ['วันที่', 'สินค้า', 'ลูกค้า', 'กก.', 'ทะเบียนรถ', 'หมายเหตุ'],
          ...data.loads.map((r) => [
            r.date,
            prodMap.get(r.productId) || '',
            custMap.get(r.customerId) || '',
            r.totalKg,
            r.vehicle,
            r.note,
          ]),
        ],
        `loads-${getTodayISO()}.csv`
      );
    } else if (type === 'bills') {
      downloadCsvRows(
        [
          ['เลขที่บิล', 'วันที่', 'สินค้า', 'ลูกค้า', 'กก.', 'ราคา/กก.', 'ยอด', 'บิลเก่า', 'หมายเหตุ'],
          ...data.bills.map((r) => [
            r.billNo,
            r.date,
            prodMap.get(r.productId) || '',
            custMap.get(r.customerId) || '',
            r.weightKg,
            r.pricePerKg,
            r.totalAmount,
            r.legacy ? 'ใช่' : 'ไม่',
            r.note,
          ]),
        ],
        `bills-${getTodayISO()}.csv`
      );
    } else if (type === 'collections') {
      downloadCsvRows(
        [
          ['วันที่', 'เลขที่บิล', 'ลูกค้า', 'จำนวนเงิน', 'วิธี', 'สถานะ', 'หมายเหตุ'],
          ...data.collections.map((r) => [
            r.date,
            r.billNo,
            custMap.get(r.customerId) || '',
            r.amount,
            r.method,
            r.status,
            r.note,
          ]),
        ],
        `collections-${getTodayISO()}.csv`
      );
    } else if (type === 'expenses') {
      downloadCsvRows(
        [
          ['วันที่', 'หมวด', 'จำนวนเงิน', 'หมายเหตุ'],
          ...data.expenses.map((r) => [r.date, r.category, r.amount, r.note || r.description]),
        ],
        `expenses-${getTodayISO()}.csv`
      );
    } else {
      downloadCsvRows(
        [
          ['วันที่', 'สินค้า', 'Supplier', 'กก.', 'สาเหตุ', 'มูลค่า', 'สถานะ', 'ตัดสต็อก', 'หมายเหตุ'],
          ...data.claims.map((r) => [
            r.date,
            prodMap.get(r.productId) || '',
            supMap.get(r.supplierId) || '',
            r.weightKg,
            r.reason,
            r.claimAmount,
            r.status,
            r.deductStock ? 'ใช่' : 'ไม่',
            r.note,
          ]),
        ],
        `claims-${getTodayISO()}.csv`
      );
    }
  };

  return (
    <div>
      <div className="panel">
        <h2>สำรองข้อมูล</h2>
        <p className="muted">
          ดาวน์โหลด JSON ทั้งหมด (รูปแบบเดียวกับเวอร์ชันเดิม) · ควรสำรองไว้ก่อนล้างข้อมูล
        </p>
        <div className="quick-actions">
          <button type="button" className="v4-btn" onClick={handleBackupJson}>
            ดาวน์โหลด JSON
          </button>
          <button type="button" className="v4-btn secondary" onClick={onGoStorage}>
            ไปจัดการพื้นที่ข้อมูล
          </button>
        </div>
      </div>

      <div className="panel">
        <h2>กู้คืน / นำเข้าจาก JSON สู่ Google Sheets</h2>
        <p className="muted">
          รองรับไฟล์ JSON ที่ Export มาจากระบบ V4 เดิม เพื่อย้ายข้อมูลทั้งหมดมาเก็บใน Google Sheets
        </p>
        <input type="file" accept=".json,application/json" onChange={handleFileChange} />
        {selectedFile && previewSummary && (
          <div style={{ marginTop: 12 }}>
            <div className="notice">
              พบข้อมูล: สินค้า {previewSummary.counts.products} · Supplier{' '}
              {previewSummary.counts.suppliers} · ลูกค้า {previewSummary.counts.customers} · ซื้อ{' '}
              {previewSummary.counts.purchases} · ขึ้นรถ {previewSummary.counts.loads} · บิล{' '}
              {previewSummary.counts.bills} · เก็บเงิน {previewSummary.counts.collections} ·
              ค่าใช้จ่าย {previewSummary.counts.expenses} · เคลม {previewSummary.counts.claims}
              {previewSummary.duplicateIds.length > 0 && (
                <div>
                  พบรหัสซ้ำในระบบ {previewSummary.duplicateIds.length} รายการ
                </div>
              )}
            </div>
            <div className="toolbar">
              <label className="muted">
                หากพบรหัสซ้ำ:
                <select
                  value={duplicatePolicy}
                  onChange={(e) => setDuplicatePolicy(e.target.value as DuplicatePolicy)}
                  style={{ marginLeft: 8 }}
                >
                  <option value="skip">ข้ามรายการที่ซ้ำ (แนะนำ)</option>
                  <option value="update">อัปเดตทับรายการเดิม</option>
                  <option value="cancel">ยกเลิกถ้ารหัสซ้ำ</option>
                </select>
              </label>
              <button
                type="button"
                className="v4-btn"
                onClick={handleImport}
                disabled={importing}
              >
                {importing ? 'กำลังนำเข้า...' : 'นำเข้าสู่ Google Sheets'}
              </button>
            </div>
          </div>
        )}
        {importResult && (
          <div className="notice" style={{ marginTop: 10 }}>
            นำเข้าสำเร็จ {importResult.imported} · อัปเดต {importResult.updated} · ข้าม{' '}
            {importResult.skipped}
          </div>
        )}
      </div>

      <div className="panel">
        <h2>สรุปข้อมูลใน Google Sheets</h2>
        <p>
          สินค้า {data.products.length} · Supplier {data.suppliers.length} · ลูกค้า{' '}
          {data.customers.length}
          <br />
          ซื้อ {data.purchases.length} · ขึ้นรถ {data.loads.length} · บิล {data.bills.length} ·
          เก็บเงิน {data.collections.length} · ค่าใช้จ่าย {data.expenses.length} · เคลม{' '}
          {data.claims.length}
        </p>
      </div>

      <div className="panel">
        <h2>ส่งออก CSV แยกหมวด</h2>
        <div className="quick-actions">
          <button
            type="button"
            className="v4-btn secondary"
            onClick={() => exportQuickCsv('purchases')}
          >
            CSV ซื้อสินค้า
          </button>
          <button
            type="button"
            className="v4-btn secondary"
            onClick={() => exportQuickCsv('loads')}
          >
            CSV ขึ้นรถ
          </button>
          <button
            type="button"
            className="v4-btn secondary"
            onClick={() => exportQuickCsv('bills')}
          >
            CSV บิล
          </button>
          <button
            type="button"
            className="v4-btn secondary"
            onClick={() => exportQuickCsv('collections')}
          >
            CSV เก็บเงิน
          </button>
          <button
            type="button"
            className="v4-btn secondary"
            onClick={() => exportQuickCsv('expenses')}
          >
            CSV ค่าใช้จ่าย
          </button>
          <button
            type="button"
            className="v4-btn secondary"
            onClick={() => exportQuickCsv('claims')}
          >
            CSV เคลม
          </button>
        </div>
      </div>
    </div>
  );
};
