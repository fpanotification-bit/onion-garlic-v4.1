import React, { useEffect, useMemo, useState } from 'react';
import type { Bill, Load, MenuId, ShopData } from '../../types/shop';
import { ApiError, api } from '../../services/apiClient';
import {
  addDaysISO,
  coerceDateInputValue,
  computeBillGroups,
  computeBillsWithCollections,
  computeLoadsWithStatus,
  downloadCsvRows,
  fmtNum,
  getTodayISO,
  money,
  moneyShort,
  niceDate,
  normalizeDateISO,
  round3,
} from '../../utils/calculations';
import { ConfirmModal, FlowBar, MultiSelect, type ToastMessage } from '../ui/CommonUI';

/* ===== Shared V4 Bill Modal (ตัดบิลกลับ) ===== */
export const BillModal: React.FC<{
  data: ShopData;
  loadId: string;
  editBill?: Bill | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}> = ({ data, loadId, editBill, onClose, onSaved, notify }) => {
  const load = data.loads.find((l) => l.id === loadId);
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);

  const billedSoFar = useMemo(
    () =>
      data.bills
        .filter((b) => b.loadId === loadId && (!editBill || b.id !== editBill.id))
        .reduce((s, b) => s + Number(b.weightKg || 0), 0),
    [data.bills, loadId, editBill]
  );

  const totalLoadKg = Number(load?.totalKg || 0);
  const rem = round3(totalLoadKg - billedSoFar);

  const [date, setDate] = useState(editBill ? normalizeDateISO(editBill.date) : getTodayISO());
  const [billNo, setBillNo] = useState(editBill?.billNo || '');
  const [customerId, setCustomerId] = useState(
    editBill?.customerId || load?.customerId || ''
  );
  const [weightKg, setWeightKg] = useState(
    editBill ? String(editBill.weightKg) : rem > 0 ? String(rem) : ''
  );
  const [pricePerKg, setPricePerKg] = useState(
    editBill ? String(editBill.pricePerKg) : ''
  );
  const [note, setNote] = useState(editBill?.note || '');
  const [busy, setBusy] = useState(false);
  const [overLoadConfirmOpen, setOverLoadConfirmOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!load) return null;

  const submitBill = async (confirmOverLoad: boolean) => {
    const kg = Number(weightKg);
    const price = Number(pricePerKg);
    if (!billNo.trim()) {
      notify('error', 'กรุณาระบุเลขที่บิล');
      return;
    }
    if (!Number.isFinite(kg) || kg <= 0) {
      notify('error', 'น้ำหนักต้องมากกว่า 0');
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      notify('error', 'ราคาขายต่อกิโลกรัมไม่ถูกต้อง');
      return;
    }

    setBusy(true);
    try {
      const normalizedDate = normalizeDateISO(date);
      if (editBill) {
        await api.updateBill(editBill.id, {
          billNo: billNo.trim(),
          date: normalizedDate,
          loadId: load.id,
          productId: load.productId,
          customerId,
          weightKg: kg,
          pricePerKg: price,
          note: note.trim(),
          legacy: false,
        });
        notify('success', `แก้ไขบิล ${billNo.trim()} เรียบร้อยแล้ว`);
      } else {
        await api.createBill({
          billNo: billNo.trim(),
          date: normalizedDate,
          loadId: load.id,
          productId: load.productId,
          customerId,
          weightKg: kg,
          pricePerKg: price,
          note: note.trim(),
          legacy: false,
          confirmOverLoad,
        });
        notify('success', `บันทึกตัดบิล ${billNo.trim()} เรียบร้อยแล้ว`);
      }
      setOverLoadConfirmOpen(false);
      await onSaved();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.requiresConfirmation && !confirmOverLoad) {
        setOverLoadConfirmOpen(true);
      } else {
        notify('error', (err as Error).message || 'บันทึกตัดบิลไม่สำเร็จ');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-back"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-v4">
        <h3>
          {editBill ? 'แก้ไขบิล' : 'ตัดบิลกลับ'} · {productMap.get(load.productId)?.name || 'ไม่พบสินค้า'}
        </h3>
        <div className="notice">
          ขึ้นรถ <b>{fmtNum(totalLoadKg)}</b> · ตัดแล้ว <b>{fmtNum(billedSoFar)}</b> · เหลือ{' '}
          <b>{fmtNum(rem)}</b> กก.
        </div>
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void submitBill(false);
          }}
        >
          <div className="field">
            <label>วันที่บิล *</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(coerceDateInputValue(e.target.value))}
              required
            />
            <div className="muted" style={{ marginTop: 4 }}>
              ตรงกับวันที่ไทย: <b>{niceDate(normalizeDateISO(date))}</b> (พ.ศ.)
            </div>
          </div>
          <div className="field">
            <label>เลขที่บิล *</label>
            <input
              value={billNo}
              onChange={(e) => setBillNo(e.target.value)}
              placeholder="เช่น B-001"
              required
            />
            <div className="muted" style={{ marginTop: 4 }}>
              เลขเดียวกันวันเดียวกันจะรวมยอดตั้งเก็บเงิน
            </div>
          </div>
          <div className="field">
            <label>ลูกค้า</label>
            <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">ไม่ระบุ</option>
              {data.customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>น้ำหนักตามบิล (กก.) *</label>
            <input
              type="number"
              min="0.001"
              step="0.001"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label>ราคาขายต่อกก. *</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={pricePerKg}
              onChange={(e) => setPricePerKg(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label>หมายเหตุ</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="form-actions">
            <button type="submit" className="v4-btn" disabled={busy}>
              {busy ? 'กำลังบันทึก...' : 'บันทึกตัดบิล'}
            </button>
            <button type="button" className="v4-btn secondary" onClick={onClose} disabled={busy}>
              ปิด
            </button>
          </div>
        </form>
      </div>

      <ConfirmModal
        open={overLoadConfirmOpen}
        title="น้ำหนักตัดบิลเกินขึ้นรถ"
        message={`น้ำหนักตัดบิล (${weightKg} กก.) เกินน้ำหนักขึ้นรถคงเหลือ (${fmtNum(rem)} กก.)\n\nต้องการบันทึกตัดบิลเกินจำนวนใช่หรือไม่?`}
        confirmLabel="ยืนยันตัดบิลเกิน"
        variant="warning"
        busy={busy}
        onCancel={() => setOverLoadConfirmOpen(false)}
        onConfirm={() => submitBill(true)}
      />
    </div>
  );
};

/* ===== Loads View (ขึ้นรถ + ยกยอดค้างตัดบิล) ===== */
interface LoadsViewProps {
  data: ShopData;
  preloadProductId?: string;
  onClearPreloadProduct?: () => void;
  onNavigate: (menu: MenuId) => void;
  onOpenBillModal: (loadId: string) => void;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

const DEFAULT_OPEN_STATUSES = ['รอตัดบิล', 'ตัดบิลบางส่วน', 'เกินจำนวน'];

export const LoadsView: React.FC<LoadsViewProps> = ({
  data,
  preloadProductId,
  onClearPreloadProduct,
  onNavigate,
  onOpenBillModal,
  onRefresh,
  notify,
}) => {
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const customerMap = useMemo(() => new Map(data.customers.map((c) => [c.id, c])), [data.customers]);
  const loadsWithStatus = useMemo(
    () => computeLoadsWithStatus(data.loads, data.bills),
    [data.loads, data.bills]
  );

  // Inline load form
  const [editId, setEditId] = useState<string | null>(null);
  const [date, setDate] = useState(getTodayISO());
  const [productId, setProductId] = useState(preloadProductId || '');
  const [totalKg, setTotalKg] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (preloadProductId) {
      setProductId(preloadProductId);
      onClearPreloadProduct?.();
    }
  }, [preloadProductId, onClearPreloadProduct]);

  // Carry-forward panel state
  const openCandidates = useMemo(
    () =>
      loadsWithStatus
        .filter((l) => l.remainingKg > 0.0005)
        .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id.localeCompare(b.id)),
    [loadsWithStatus]
  );
  const openKgSum = openCandidates.reduce((s, x) => s + x.remainingKg, 0);

  const [carryToDate, setCarryToDate] = useState(() => addDaysISO(getTodayISO(), 1));
  const [selectedCarryIds, setSelectedCarryIds] = useState<string[]>([]);
  const [carryPreviewLines, setCarryPreviewLines] = useState<string[] | null>(null);
  const [carryConfirmOpen, setCarryConfirmOpen] = useState(false);
  const [carryBusy, setCarryBusy] = useState(false);

  // Keep default selection synced when openCandidates changes
  useEffect(() => {
    setSelectedCarryIds(openCandidates.map((x) => x.id));
  }, [openCandidates]);

  // History filters (default = open load statuses!)
  const [filterText, setFilterText] = useState('');
  const [filterStatuses, setFilterStatuses] = useState<string[]>(DEFAULT_OPEN_STATUSES);
  const [filterProducts, setFilterProducts] = useState<string[]>([]);
  const [filterCustomers, setFilterCustomers] = useState<string[]>([]);
  const [filterDate, setFilterDate] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Load | null>(null);

  const resetForm = () => {
    setEditId(null);
    setDate(getTodayISO());
    setProductId('');
    setTotalKg('');
    setCustomerId('');
    setVehicle('');
    setNote('');
  };

  const startEdit = (l: Load) => {
    setEditId(l.id);
    setDate(normalizeDateISO(l.date));
    setProductId(l.productId);
    setTotalKg(String(l.totalKg));
    setCustomerId(l.customerId || '');
    setVehicle(l.vehicle || '');
    setNote(l.note || '');
  };

  const handleSaveLoad = async (e: React.FormEvent) => {
    e.preventDefault();
    const kg = Number(totalKg);
    if (!productId) {
      notify('error', 'กรุณาเลือกสินค้า');
      return;
    }
    if (!Number.isFinite(kg) || kg <= 0) {
      notify('error', 'จำนวนขึ้นรถต้องมากกว่า 0');
      return;
    }

    if (editId) {
      const target = loadsWithStatus.find((x) => x.id === editId);
      if (target && kg + 0.0005 < target.billedKg) {
        notify('error', `ลดน้ำหนักไม่ได้ ต่ำกว่ายอดตัดบิลแล้ว (${fmtNum(target.billedKg)} กก.)`);
        return;
      }
    }

    setBusy(true);
    try {
      const normalizedDate = normalizeDateISO(date);
      const payload = {
        date: normalizedDate,
        loadType: 'ส่งลูกค้า',
        productId,
        customerId,
        totalKg: kg,
        vehicle: vehicle.trim(),
        note: note.trim(),
      };
      if (editId) {
        await api.updateLoad(editId, payload);
        notify('success', 'แก้ไขรายการขึ้นรถเรียบร้อยแล้ว');
      } else {
        await api.createLoad(payload);
        notify('success', 'บันทึกรายการขึ้นรถเรียบร้อยแล้ว');
      }
      resetForm();
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'บันทึกรายการขึ้นรถไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewCarry = () => {
    const picked = openCandidates.filter((x) => selectedCarryIds.includes(x.id));
    if (picked.length === 0) {
      setCarryPreviewLines(['ยังไม่ได้เลือกรายการ']);
      return;
    }
    const targetDate = normalizeDateISO(carryToDate);
    const sum = picked.reduce((s, x) => s + x.remainingKg, 0);
    setCarryPreviewLines([
      `จะยก ${picked.length} รายการ รวม ${fmtNum(sum)} กก. ไปวันที่ ${niceDate(targetDate)}`,
      ...picked.map(
        (x) =>
          `• ${niceDate(x.date)} ${productMap.get(x.productId)?.name || ''}: ค้าง ${fmtNum(x.remainingKg)} → วันใหม่ ${fmtNum(x.remainingKg)} / วันเดิมเหลือ ${fmtNum(x.billedKg)}`
      ),
    ]);
  };

  const handleConfirmCarry = async () => {
    const picked = openCandidates.filter((x) => selectedCarryIds.includes(x.id));
    if (!carryToDate || picked.length === 0) return;
    const targetDate = normalizeDateISO(carryToDate);

    setCarryBusy(true);
    let done = 0;
    try {
      for (const l of picked) {
        const carryKg = round3(l.remainingKg);
        if (carryKg <= 0) continue;
        const newOldKg = round3(l.billedKg);
        const noteExtra = `ยกยอดค้าง ${fmtNum(carryKg)} กก. ไป ${targetDate}`;
        const baseNote = (l.note || '').replace(/\s*\|?\s*ยกยอดค้าง.*$/, '').trim();

        if (newOldKg <= 0.0005) {
          await api.updateLoad(l.id, {
            date: targetDate,
            note: (baseNote ? `${baseNote} | ` : '') + `ยกมาจากก่อนหน้า · ${noteExtra}`,
          });
        } else {
          await api.updateLoad(l.id, {
            totalKg: newOldKg,
            note: (baseNote ? `${baseNote} | ` : '') + noteExtra,
          });
          await api.createLoad({
            date: targetDate,
            loadType: l.loadType || 'ส่งลูกค้า',
            productId: l.productId,
            customerId: l.customerId || '',
            totalKg: carryKg,
            vehicle: l.vehicle || '',
            note:
              `ยกยอดจาก ${l.date || niceDate(l.date)} · ต้นทาง ${fmtNum(carryKg)} กก.` +
              (l.note && !l.note.includes('ยกยอด') ? ` · ${l.note}` : ''),
          });
        }
        done++;
      }
      setCarryConfirmOpen(false);
      setCarryPreviewLines(null);
      notify('success', `ยกยอดสำเร็จ ${done} รายการ ไปวันที่ ${niceDate(targetDate)}`);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ยกยอดค้างตัดบิลไม่สำเร็จ');
    } finally {
      setCarryBusy(false);
    }
  };

  const handleDeleteLoad = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.deleteLoad(deleteTarget.id);
      notify('success', 'ลบรายการขึ้นรถเรียบร้อยแล้ว');
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบรายการขึ้นรถไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const filteredLoads = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return [...loadsWithStatus]
      .filter((r) => {
        if (filterDate && r.date !== filterDate) return false;
        if (filterStatuses.length > 0 && !filterStatuses.includes(r.status)) return false;
        if (filterProducts.length > 0 && !filterProducts.includes(r.productId)) return false;
        if (filterCustomers.length > 0 && !filterCustomers.includes(r.customerId)) return false;
        if (q) {
          const hay = `${productMap.get(r.productId)?.name || ''} ${r.loadType} ${customerMap.get(r.customerId)?.name || ''} ${r.vehicle || ''} ${r.note || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [
    loadsWithStatus,
    filterDate,
    filterStatuses,
    filterProducts,
    filterCustomers,
    filterText,
    productMap,
    customerMap,
  ]);

  const handleExportCsv = () => {
    const rows: (string | number)[][] = [
      ['วันที่', 'ประเภท', 'สินค้า', 'ลูกค้า', 'ขึ้นรถ กก.', 'ตัดบิลแล้ว', 'เหลือ', 'สถานะ', 'รถ', 'หมายเหตุ'],
      ...loadsWithStatus.map((r) => [
        r.date || '',
        r.loadType === 'ส่งลูกค้า' ? 'ขึ้นรถ-ส่งลูกค้า' : r.loadType || '-',
        productMap.get(r.productId)?.name || 'ไม่พบสินค้า',
        customerMap.get(r.customerId)?.name || '-',
        r.totalKg,
        r.billedKg,
        r.remainingKg,
        r.status,
        r.vehicle || '',
        r.note || '',
      ]),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `loads-${getTodayISO()}.csv`);
  };

  const pickedCarry = openCandidates.filter((x) => selectedCarryIds.includes(x.id));
  const pickedCarrySum = pickedCarry.reduce((s, x) => s + x.remainingKg, 0);

  return (
    <div>
      <FlowBar active="loads" onNavigate={(p) => onNavigate(p)} />

      <div className="notice">
        หน้านี้เปิดมาแสดง <b>คงค้างตัดบิล</b> เป็นค่าเริ่มต้น · ใช้ปุ่ม <b>ยืนยันยกยอดไปวันถัดไป</b> เมื่อต้องการยกยอดค้าง
      </div>

      <div className="grid2">
        <div className="panel">
          <h2>{editId ? 'แก้ไข' : 'บันทึก'}ขึ้นรถ (ตัดสต็อก)</h2>
          <form className="form-grid" onSubmit={handleSaveLoad}>
            <div className="field">
              <label>วันที่ *</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(coerceDateInputValue(e.target.value))}
                required
              />
              <div className="muted" style={{ marginTop: 4 }}>
                ตรงกับวันที่ไทย: <b>{niceDate(normalizeDateISO(date))}</b> (พ.ศ.)
              </div>
            </div>
            <div className="field">
              <label>สินค้า *</label>
              <select
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                required
              >
                <option value="">เลือกสินค้า</option>
                {data.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>จำนวนขึ้นรถ-ส่งลูกค้า (กก.) *</label>
              <div className="qty-card">
                <div className="hint">ตัดสต็อกทันที · รอตัดบิลกลับทีหลัง</div>
                <input
                  type="number"
                  min="0.001"
                  step="0.001"
                  value={totalKg}
                  onChange={(e) => setTotalKg(e.target.value)}
                  placeholder="0"
                  required
                />
              </div>
            </div>
            <div className="field">
              <label>ลูกค้า</label>
              <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                <option value="">ไม่ระบุ</option>
                {data.customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>ทะเบียนรถ / รอบส่ง</label>
              <input value={vehicle} onChange={(e) => setVehicle(e.target.value)} />
            </div>
            <div className="field">
              <label>หมายเหตุ</label>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="form-actions">
              <button type="submit" className="v4-btn" disabled={busy}>
                {busy ? 'กำลังบันทึก...' : 'บันทึกขึ้นรถ'}
              </button>
              {editId && (
                <button
                  type="button"
                  className="v4-btn secondary"
                  onClick={resetForm}
                  disabled={busy}
                >
                  ยกเลิก
                </button>
              )}
            </div>
          </form>
        </div>

        <div className="panel">
          <div className="section-head">
            <h2>การทำรายการ · ยกยอดค้างตัดบิล</h2>
            <span className="pill warn">
              {openCandidates.length} รายการ · {fmtNum(openKgSum)} กก.
            </span>
          </div>
          <div className="notice warn">
            ใช้เมื่อสิ้นวันยังตัดบิลไม่ครบ · ระบบจะ <b>ลดยอดขึ้นรถวันเดิม</b> เหลือเท่าที่ตัดบิลแล้ว
            แล้ว <b>สร้างรายการขึ้นรถวันถัดไป</b> = ยอดค้าง (สต็อกสุทธิไม่เปลี่ยน) · ต้องกดยืนยัน
          </div>
          <div className="form-grid">
            <div className="field">
              <label>วันที่ยกไป *</label>
              <input
                type="date"
                value={carryToDate}
                onChange={(e) => setCarryToDate(coerceDateInputValue(e.target.value))}
              />
              <div className="muted" style={{ marginTop: 4 }}>
                ตรงกับวันที่ไทย: <b>{niceDate(normalizeDateISO(carryToDate))}</b> (พ.ศ.)
              </div>
            </div>
            <div className="check-list" style={{ maxHeight: 220, overflow: 'auto' }}>
              {openCandidates.length === 0 ? (
                <div className="empty">ไม่มียอดค้างตัดบิลให้ยก</div>
              ) : (
                openCandidates.map((x) => {
                  const checked = selectedCarryIds.includes(x.id);
                  const pillCls =
                    x.status === 'รอตัดบิล'
                      ? 'warn'
                      : x.status === 'ตัดบิลบางส่วน'
                        ? 'blue'
                        : 'bad';
                  return (
                    <label key={x.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedCarryIds((prev) =>
                            prev.includes(x.id)
                              ? prev.filter((id) => id !== x.id)
                              : [...prev, x.id]
                          )
                        }
                      />
                      <span>
                        <b>{niceDate(x.date)}</b> · {productMap.get(x.productId)?.name || 'ไม่พบสินค้า'}
                        {x.customerId ? ` · ${customerMap.get(x.customerId)?.name || ''}` : ''}
                        <div className="muted">
                          ขึ้นรถ {fmtNum(x.totalKg)} · ตัดแล้ว {fmtNum(x.billedKg)} ·{' '}
                          <b>ค้าง {fmtNum(x.remainingKg)} กก.</b> ·{' '}
                          <span className={`pill ${pillCls}`}>{x.status}</span>
                          {x.note?.includes('ยกมาจาก') || x.note?.includes('ยกยอดจาก')
                            ? ' · ยกมาจากก่อนหน้า'
                            : ''}
                        </div>
                      </span>
                    </label>
                  );
                })
              )}
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="v4-btn secondary"
                onClick={() => setSelectedCarryIds(openCandidates.map((x) => x.id))}
              >
                เลือกทั้งหมด
              </button>
              <button
                type="button"
                className="v4-btn secondary"
                onClick={() => setSelectedCarryIds([])}
              >
                ไม่เลือก
              </button>
              <button
                type="button"
                className="v4-btn"
                onClick={handlePreviewCarry}
              >
                ดูสรุปก่อนยืนยัน
              </button>
              <button
                type="button"
                className="v4-btn danger"
                onClick={() => {
                  if (!carryToDate) {
                    notify('error', 'กรุณาเลือกวันที่ยกไป');
                    return;
                  }
                  if (pickedCarry.length === 0) {
                    notify('error', 'กรุณาเลือกรายการที่ต้องการยกยอดก่อน');
                    return;
                  }
                  setCarryConfirmOpen(true);
                }}
              >
                ยืนยันยกยอดไปวันถัดไป
              </button>
            </div>
            {carryPreviewLines && (
              <div className="muted" style={{ marginTop: 8 }}>
                {carryPreviewLines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="section-head">
          <h2>ประวัติขึ้นรถ</h2>
          <div className="quick-actions">
            <span className="pill">ค่าเริ่มต้น: คงค้างตัดบิล</span>
            <span className="pill">{data.loads.length} รายการ</span>
          </div>
        </div>

        <div className="toolbar">
          <input
            placeholder="ค้นหา"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
          <MultiSelect
            options={[
              { value: 'รอตัดบิล', label: 'รอตัดบิล' },
              { value: 'ตัดบิลบางส่วน', label: 'ตัดบางส่วน' },
              { value: 'เกินจำนวน', label: 'บิลเกิน' },
              { value: 'ตัดบิลครบ', label: 'ตัดครบ' },
            ]}
            selected={filterStatuses}
            onChange={setFilterStatuses}
            allLabel="ทุกสถานะ"
          />
          <MultiSelect
            options={data.products.map((p) => ({ value: p.id, label: p.name }))}
            selected={filterProducts}
            onChange={setFilterProducts}
            allLabel="ทุกสินค้า"
          />
          <MultiSelect
            options={data.customers.map((c) => ({ value: c.id, label: c.name }))}
            selected={filterCustomers}
            onChange={setFilterCustomers}
            allLabel="ทุกลูกค้า"
          />
          <input
            type="date"
            value={filterDate}
            onChange={(e) => setFilterDate(coerceDateInputValue(e.target.value))}
          />
          <button type="button" className="v4-btn secondary" onClick={handleExportCsv}>
            ส่งออก CSV
          </button>
        </div>

        {filteredLoads.length === 0 ? (
          <div className="empty">ไม่พบรายการตามตัวกรอง (ค่าเริ่มต้น = คงค้างตัดบิล)</div>
        ) : (
          <div className="table-wrap">
            <table className="v4-table">
              <thead>
                <tr>
                  <th>วันที่</th>
                  <th>ประเภท</th>
                  <th>สินค้า</th>
                  <th className="right">ขึ้นรถ</th>
                  <th className="right">ตัดบิลแล้ว</th>
                  <th className="right">เหลือ</th>
                  <th>สถานะ</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {filteredLoads.map((r) => {
                  const pillCls =
                    r.status === 'รอตัดบิล'
                      ? 'warn'
                      : r.status === 'ตัดบิลบางส่วน'
                        ? 'blue'
                        : r.status === 'เกินจำนวน'
                          ? 'bad'
                          : '';
                  return (
                    <tr key={r.id}>
                      <td>
                        {niceDate(r.date)}
                        {r.vehicle && <div className="muted">รถ: {r.vehicle}</div>}
                        {r.note?.includes('ยกยอดจาก') && <div className="muted">↩ ยกยอด</div>}
                      </td>
                      <td>
                        <span className={`pill ${r.loadType === 'ส่งลูกค้า' ? 'blue' : ''}`}>
                          {r.loadType === 'ส่งลูกค้า' ? 'ขึ้นรถ-ส่งลูกค้า' : r.loadType || 'ขึ้นรถ-ส่งลูกค้า'}
                        </span>
                        {r.customerId && (
                          <div className="muted">{customerMap.get(r.customerId)?.name || '-'}</div>
                        )}
                      </td>
                      <td>
                        {productMap.get(r.productId)?.name || 'ไม่พบสินค้า'}
                        {r.note && <div className="muted">{r.note}</div>}
                      </td>
                      <td className="right">
                        <b>{fmtNum(r.totalKg)}</b>
                      </td>
                      <td className="right">{fmtNum(r.billedKg)}</td>
                      <td className="right">
                        <b>{fmtNum(r.remainingKg)}</b>
                      </td>
                      <td>
                        <span className={`pill ${pillCls}`}>
                          {r.status === 'เกินจำนวน'
                            ? 'บิลเกินขึ้นรถ'
                            : r.status === 'ตัดบิลบางส่วน'
                              ? 'ตัดบางส่วน'
                              : r.status === 'ตัดบิลครบ'
                                ? 'ตัดครบ'
                                : r.status}
                        </span>
                      </td>
                      <td>
                        <div className="quick-actions">
                          <button
                            type="button"
                            className="v4-btn small"
                            onClick={() => onOpenBillModal(r.id)}
                          >
                            ตัดบิล
                          </button>
                          <button
                            type="button"
                            className="v4-btn secondary small"
                            onClick={() => startEdit(r)}
                          >
                            แก้ไข
                          </button>
                          <button
                            type="button"
                            className="v4-btn danger small"
                            onClick={() => setDeleteTarget(r)}
                          >
                            ลบ
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={carryConfirmOpen}
        title="ยืนยันการทำรายการยกยอดค้างตัดบิล"
        message={`ไปวันที่: ${niceDate(carryToDate)}\nจำนวน: ${pickedCarry.length} รายการ\nรวม: ${fmtNum(pickedCarrySum)} กก.\n\nระบบจะลดยอดวันเดิมเหลือเท่าที่ตัดบิลแล้ว แล้วสร้างรายการวันใหม่`}
        confirmLabel="ยืนยันยกยอด"
        variant="warning"
        busy={carryBusy}
        onCancel={() => setCarryConfirmOpen(false)}
        onConfirm={handleConfirmCarry}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="ยืนยันลบรายการขึ้นรถ"
        message={`ต้องการลบรายการขึ้นรถวันที่ ${deleteTarget ? niceDate(deleteTarget.date) : ''} (${deleteTarget ? fmtNum(deleteTarget.totalKg) : 0} กก.) ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDeleteLoad}
      />
    </div>
  );
};

/* ===== Billing View (ตัดบิลกลับ) ===== */
interface BillingViewProps {
  data: ShopData;
  onNavigate: (menu: MenuId) => void;
  onOpenBillModal: (loadId: string, editBill?: Bill | null) => void;
  onGoCollect: (billNo: string, billDate: string) => void;
  onEditLegacyBill: (billId: string) => void;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const BillingView: React.FC<BillingViewProps> = ({
  data,
  onNavigate,
  onOpenBillModal,
  onGoCollect,
  onEditLegacyBill,
  onRefresh,
  notify,
}) => {
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const customerMap = useMemo(() => new Map(data.customers.map((c) => [c.id, c])), [data.customers]);
  const loadMap = useMemo(() => new Map(data.loads.map((l) => [l.id, l])), [data.loads]);

  const loadsWithStatus = useMemo(
    () => computeLoadsWithStatus(data.loads, data.bills),
    [data.loads, data.bills]
  );
  const billsWithCol = useMemo(
    () => computeBillsWithCollections(data.bills, data.collections),
    [data.bills, data.collections]
  );
  const billGroups = useMemo(() => computeBillGroups(billsWithCol), [billsWithCol]);
  const groupByBillId = useMemo(() => {
    const map = new Map<string, (typeof billGroups)[number]>();
    for (const g of billGroups) {
      for (const item of g.items) {
        map.set(item.id, g);
      }
    }
    return map;
  }, [billGroups]);

  const openLoads = useMemo(
    () =>
      loadsWithStatus
        .filter((l) => l.status !== 'ตัดบิลครบ')
        .sort((a, b) => (a.date || '').localeCompare(b.date || '')),
    [loadsWithStatus]
  );

  const sortedBills = useMemo(
    () => [...billsWithCol].sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [billsWithCol]
  );

  const [deleteTarget, setDeleteTarget] = useState<Bill | null>(null);
  const [busy, setBusy] = useState(false);

  const handleDeleteBill = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.deleteBill(deleteTarget.id);
      notify('success', 'ลบบิลเรียบร้อยแล้ว');
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบบิลไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleExportBillsCsv = () => {
    const rows: (string | number)[][] = [
      ['เลขที่บิล', 'วันที่บิล', 'สินค้า', 'ลูกค้า', 'กก.', 'ราคา/กก.', 'ยอด', 'เก็บแล้ว', 'ค้าง', 'สถานะเก็บ', 'บิลเก่า', 'หมายเหตุ'],
      ...billsWithCol.map((b) => [
        b.billNo,
        b.date || '',
        productMap.get(b.productId)?.name || (b.legacy ? 'บิลเก่า' : '-'),
        customerMap.get(b.customerId)?.name || '-',
        b.weightKg,
        b.pricePerKg,
        b.totalAmount,
        b.paidAmount,
        b.outstandingAmount,
        b.collectionStatus,
        b.legacy ? 'ใช่' : 'ไม่',
        b.note || '',
      ]),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `bills-${getTodayISO()}.csv`);
  };

  return (
    <div>
      <FlowBar active="billing" onNavigate={(p) => onNavigate(p)} />

      <div className="notice">
        ตัดบิลจาก <b>ขึ้นรถ-ส่งลูกค้า</b> · เลขบิลเดียวกันวันเดียวกันจะ <b>รวมยอดตั้งเก็บเงิน</b>
      </div>

      <div className="panel">
        <div className="section-head">
          <h2>รอตัดบิล</h2>
          <div className="quick-actions">
            <span className="pill warn">{openLoads.length} รายการ</span>
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => onNavigate('loads')}
            >
              ไปขึ้นรถ / ยกยอด
            </button>
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => onNavigate('billTx')}
            >
              ดูรายการตัดบิล
            </button>
          </div>
        </div>

        {openLoads.length === 0 ? (
          <div className="empty">ไม่มีรายการค้างตัดบิล</div>
        ) : (
          <div className="table-wrap">
            <table className="v4-table">
              <thead>
                <tr>
                  <th>วันที่ขึ้นรถ</th>
                  <th>ประเภท</th>
                  <th>สินค้า</th>
                  <th className="right">ขึ้นรถ</th>
                  <th className="right">ตัดแล้ว</th>
                  <th className="right">เหลือ</th>
                  <th>สถานะ</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {openLoads.map((l) => {
                  const pillCls =
                    l.status === 'รอตัดบิล'
                      ? 'warn'
                      : l.status === 'ตัดบิลบางส่วน'
                        ? 'blue'
                        : 'bad';
                  return (
                    <tr key={l.id}>
                      <td>{niceDate(l.date)}</td>
                      <td>
                        <span className="pill blue">
                          {l.loadType === 'ส่งลูกค้า' ? 'ขึ้นรถ-ส่งลูกค้า' : l.loadType}
                        </span>
                        <div className="muted">
                          {l.customerId ? customerMap.get(l.customerId)?.name || '—' : '—'}
                        </div>
                      </td>
                      <td>{productMap.get(l.productId)?.name || 'ไม่พบสินค้า'}</td>
                      <td className="right">{fmtNum(l.totalKg)}</td>
                      <td className="right">{fmtNum(l.billedKg)}</td>
                      <td className="right">
                        <b>{fmtNum(l.remainingKg)}</b>
                      </td>
                      <td>
                        <span className={`pill ${pillCls}`}>
                          {l.status === 'เกินจำนวน'
                            ? 'บิลเกินขึ้นรถ'
                            : l.status === 'ตัดบิลบางส่วน'
                              ? 'ตัดบางส่วน'
                              : l.status}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="v4-btn small"
                          onClick={() => onOpenBillModal(l.id)}
                        >
                          ตัดบิล
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="section-head">
          <h2>ประวัติบิล</h2>
          <div className="quick-actions">
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => onNavigate('billTx')}
            >
              รายการตัดบิล (ละเอียด)
            </button>
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={handleExportBillsCsv}
            >
              ส่งออก CSV
            </button>
          </div>
        </div>

        {sortedBills.length === 0 ? (
          <div className="empty">ยังไม่มีบิล</div>
        ) : (
          <div className="table-wrap">
            <table className="v4-table">
              <thead>
                <tr>
                  <th>เลขที่บิล</th>
                  <th>วันที่</th>
                  <th>อ้างอิง</th>
                  <th>สินค้า</th>
                  <th>ลูกค้า</th>
                  <th className="right">กก.</th>
                  <th className="right">ยอดบิล</th>
                  <th>เก็บเงิน</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {sortedBills.map((b) => {
                  const load = b.loadId ? loadMap.get(b.loadId) : null;
                  const g = groupByBillId.get(b.id);
                  const groupRemain = g ? g.outstandingAmount : b.outstandingAmount;
                  const groupDone = g ? g.collectionStatus === 'เก็บครบแล้ว' : b.collectionStatus === 'เก็บครบแล้ว';
                  const pillCls =
                    b.collectionStatus === 'เก็บครบแล้ว'
                      ? ''
                      : b.collectionStatus === 'เก็บบางส่วน'
                        ? 'blue'
                        : 'warn';

                  return (
                    <tr key={b.id}>
                      <td>
                        <b>{b.billNo}</b>
                        {b.legacy && <div className="muted">บิลค้างเก่า</div>}
                        {g && g.items.length > 1 && (
                          <div className="muted">รวมกลุ่ม {g.items.length} รายการ</div>
                        )}
                      </td>
                      <td>{niceDate(b.date)}</td>
                      <td>
                        {b.legacy ? (
                          <span className="pill warn">คีย์บิลเก่า</span>
                        ) : load ? (
                          `${niceDate(load.date)} · ${load.loadType === 'ส่งลูกค้า' ? 'ขึ้นรถ-ส่งลูกค้า' : load.loadType}`
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{b.productId ? productMap.get(b.productId)?.name || '—' : '—'}</td>
                      <td>{customerMap.get(b.customerId)?.name || '-'}</td>
                      <td className="right">{fmtNum(b.weightKg)}</td>
                      <td className="right">
                        <b>{money(b.totalAmount)}</b>
                      </td>
                      <td>
                        {b.totalAmount <= 0 ? (
                          <span className="muted">—</span>
                        ) : (
                          <>
                            <span className={`pill ${pillCls}`}>{b.collectionStatus}</span>
                            <div className="muted">
                              {g && g.items.length > 1
                                ? `กลุ่ม ${g.items.length} รายการ · ค้าง ${moneyShort(Math.max(0, groupRemain))}`
                                : `ค้าง ${moneyShort(Math.max(0, b.outstandingAmount))}`}
                            </div>
                          </>
                        )}
                      </td>
                      <td>
                        <div className="quick-actions">
                          {!groupDone && b.totalAmount > 0 && (
                            <button
                              type="button"
                              className="v4-btn small"
                              onClick={() => onGoCollect(b.billNo, b.date)}
                            >
                              เก็บเงิน
                            </button>
                          )}
                          {b.legacy ? (
                            <button
                              type="button"
                              className="v4-btn secondary small"
                              onClick={() => onEditLegacyBill(b.id)}
                            >
                              แก้ไข
                            </button>
                          ) : (
                            load && (
                              <button
                                type="button"
                                className="v4-btn secondary small"
                                onClick={() => onOpenBillModal(load.id, b)}
                              >
                                แก้ไข
                              </button>
                            )
                          )}
                          <button
                            type="button"
                            className="v4-btn danger small"
                            onClick={() => setDeleteTarget(b)}
                          >
                            ลบ
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="ยืนยันลบบิล"
        message={`ต้องการลบบิลเลขที่ ${deleteTarget?.billNo || ''} (${deleteTarget ? money(deleteTarget.totalAmount) : ''}) ใช่หรือไม่?`}
        confirmLabel="ลบบิล"
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDeleteBill}
      />
    </div>
  );
};

/* ===== BillTx View (รายการตัดบิล แต่ละ transaction) ===== */
interface BillTxViewProps {
  data: ShopData;
  onNavigate: (menu: MenuId) => void;
  onOpenBillModal: (loadId: string, editBill?: Bill | null) => void;
  onGoCollect: (billNo: string, billDate: string) => void;
  onEditLegacyBill: (billId: string) => void;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const BillTxView: React.FC<BillTxViewProps> = ({
  data,
  onNavigate,
  onOpenBillModal,
  onGoCollect,
  onEditLegacyBill,
  onRefresh,
  notify,
}) => {
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const customerMap = useMemo(() => new Map(data.customers.map((c) => [c.id, c])), [data.customers]);
  const loadsWithStatus = useMemo(
    () => computeLoadsWithStatus(data.loads, data.bills),
    [data.loads, data.bills]
  );
  const loadMap = useMemo(
    () => new Map(loadsWithStatus.map((l) => [l.id, l])),
    [loadsWithStatus]
  );

  const billsWithCol = useMemo(
    () => computeBillsWithCollections(data.bills, data.collections),
    [data.bills, data.collections]
  );
  const billGroups = useMemo(() => computeBillGroups(billsWithCol), [billsWithCol]);
  const groupByBillId = useMemo(() => {
    const map = new Map<string, (typeof billGroups)[number]>();
    for (const g of billGroups) {
      for (const it of g.items) map.set(it.id, g);
    }
    return map;
  }, [billGroups]);

  // Filters
  const [q, setQ] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [productIds, setProductIds] = useState<string[]>([]);
  const [customerIds, setCustomerIds] = useState<string[]>([]);
  const [collectSts, setCollectSts] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'flat' | 'byLoad'>('flat');

  const [deleteTarget, setDeleteTarget] = useState<Bill | null>(null);
  const [busy, setBusy] = useState(false);

  const txRows = useMemo(() => {
    const query = q.trim().toLowerCase();
    return billsWithCol
      .map((b) => {
        const load = b.loadId ? loadMap.get(b.loadId) || null : null;
        const g = groupByBillId.get(b.id) || null;
        const productLabel = b.productId
          ? productMap.get(b.productId)?.name || 'ไม่พบสินค้า'
          : b.legacy
            ? 'บิลเก่า'
            : '—';
        const customerLabel = customerMap.get(b.customerId)?.name || '-';
        const loadLabel = b.legacy
          ? 'คีย์บิลเก่า (ไม่อ้างอิงขึ้นรถ)'
          : load
            ? `${niceDate(load.date)} · ${load.loadType === 'ส่งลูกค้า' ? 'ขึ้นรถ-ส่งลูกค้า' : load.loadType}${load.vehicle ? ` · รถ ${load.vehicle}` : ''}`
            : '— ไม่พบรายการขึ้นรถ —';
        const colKey =
          b.totalAmount <= 0
            ? 'na'
            : b.collectionStatus === 'เก็บครบแล้ว'
              ? 'done'
              : b.collectionStatus === 'เก็บบางส่วน'
                ? 'partial'
                : 'pending';
        return {
          b,
          load,
          group: g,
          productLabel,
          customerLabel,
          loadLabel,
          colKey,
        };
      })
      .filter((x) => {
        if (dateFrom && (x.b.date || '') < dateFrom) return false;
        if (dateTo && (x.b.date || '') > dateTo) return false;
        if (productIds.length > 0 && !productIds.includes(x.b.productId)) return false;
        if (customerIds.length > 0 && !customerIds.includes(x.b.customerId)) return false;
        if (collectSts.length > 0 && !collectSts.includes(x.colKey)) return false;
        if (sources.length > 0) {
          const src = x.b.legacy ? 'legacy' : 'load';
          if (!sources.includes(src)) return false;
        }
        if (query) {
          const hay = `${x.b.billNo} ${x.productLabel} ${x.customerLabel} ${x.loadLabel} ${x.b.note || ''} ${x.load?.vehicle || ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          (b.b.date || '').localeCompare(a.b.date || '') ||
          String(b.b.billNo).localeCompare(String(a.b.billNo), 'th') ||
          b.b.id.localeCompare(a.b.id)
      );
  }, [
    billsWithCol,
    loadMap,
    groupByBillId,
    productMap,
    customerMap,
    dateFrom,
    dateTo,
    productIds,
    customerIds,
    collectSts,
    sources,
    q,
  ]);

  const allKg = billsWithCol.reduce((s, b) => s + Number(b.weightKg || 0), 0);
  const allTotal = billsWithCol.reduce((s, b) => s + Number(b.totalAmount || 0), 0);

  const filtKg = txRows.reduce((s, x) => s + Number(x.b.weightKg || 0), 0);
  const filtTotal = txRows.reduce((s, x) => s + Number(x.b.totalAmount || 0), 0);
  const filtGot = txRows.reduce((s, x) => s + x.b.paidAmount, 0);
  const filtRemain = txRows.reduce((s, x) => s + Math.max(0, x.b.outstandingAmount), 0);

  const handleClearFilters = () => {
    setQ('');
    setDateFrom('');
    setDateTo('');
    setProductIds([]);
    setCustomerIds([]);
    setCollectSts([]);
    setSources([]);
    setViewMode('flat');
  };

  const handleExportFilteredCsv = () => {
    const out: (string | number)[][] = [
      [
        'เลขที่บิล',
        'วันที่บิล',
        'แหล่ง',
        'วันที่ขึ้นรถ',
        'ประเภทขึ้นรถ',
        'ทะเบียนรถ',
        'สินค้า',
        'ลูกค้า',
        'กก.',
        'ราคา/กก.',
        'ยอดบิล',
        'เก็บแล้ว',
        'ค้าง',
        'สถานะเก็บ',
        'ขึ้นรถ กก.',
        'ตัดแล้วจากขึ้นรถ',
        'เหลือขึ้นรถ',
        'สถานะขึ้นรถ',
        'หมายเหตุ',
        'billId',
        'loadId',
      ],
      ...txRows.map((x) => [
        x.b.billNo,
        x.b.date || '',
        x.b.legacy ? 'บิลเก่า' : 'จากขึ้นรถ',
        x.load?.date || '',
        x.load ? x.load.loadType : '',
        x.load?.vehicle || '',
        x.productLabel,
        x.customerLabel,
        x.b.weightKg,
        x.b.pricePerKg,
        x.b.totalAmount,
        x.b.paidAmount,
        x.b.outstandingAmount,
        x.b.collectionStatus,
        x.load?.totalKg || '',
        x.load ? x.load.billedKg : '',
        x.load ? x.load.remainingKg : '',
        x.load ? x.load.status : '',
        x.b.note || '',
        x.b.id,
        x.b.loadId || '',
      ]),
    ];
    if (out.length <= 1) out.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(out, `bill-transactions-${getTodayISO()}.csv`);
  };

  const handleExportAllBillsCsv = () => {
    const rows: (string | number)[][] = [
      ['เลขที่บิล', 'วันที่บิล', 'สินค้า', 'ลูกค้า', 'กก.', 'ราคา/กก.', 'ยอด', 'เก็บแล้ว', 'ค้าง', 'สถานะเก็บ', 'บิลเก่า', 'หมายเหตุ'],
      ...billsWithCol.map((b) => [
        b.billNo,
        b.date || '',
        b.productId ? productMap.get(b.productId)?.name || 'ไม่พบสินค้า' : b.legacy ? 'บิลเก่า' : '-',
        customerMap.get(b.customerId)?.name || '-',
        b.weightKg,
        b.pricePerKg,
        b.totalAmount,
        b.paidAmount,
        b.outstandingAmount,
        b.collectionStatus,
        b.legacy ? 'ใช่' : 'ไม่',
        b.note || '',
      ]),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `bills-${getTodayISO()}.csv`);
  };

  const handleDeleteBill = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.deleteBill(deleteTarget.id);
      notify('success', 'ลบบิลเรียบร้อยแล้ว');
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบบิลไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const renderFlatTable = (rows: typeof txRows) => {
    if (rows.length === 0) {
      return <div className="empty">ไม่พบรายการตัดบิลตามเงื่อนไข</div>;
    }
    const sKg = rows.reduce((s, x) => s + Number(x.b.weightKg || 0), 0);
    const sTotal = rows.reduce((s, x) => s + Number(x.b.totalAmount || 0), 0);
    const sGot = rows.reduce((s, x) => s + x.b.paidAmount, 0);
    const sRem = rows.reduce((s, x) => s + Math.max(0, x.b.outstandingAmount), 0);

    return (
      <div className="table-wrap">
        <table className="v4-table" style={{ minWidth: 1100 }}>
          <thead>
            <tr>
              <th>เลขที่บิล</th>
              <th>วันที่บิล</th>
              <th>อ้างอิงขึ้นรถ</th>
              <th>สินค้า</th>
              <th>ลูกค้า</th>
              <th className="right">กก. / ราคา</th>
              <th className="right">ยอดบิล</th>
              <th>สถานะเก็บ</th>
              <th>หมายเหตุ</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => {
              const g = x.group;
              const colPill =
                x.b.collectionStatus === 'เก็บครบแล้ว'
                  ? ''
                  : x.b.collectionStatus === 'เก็บบางส่วน'
                    ? 'blue'
                    : 'warn';
              const loadPill =
                x.load?.status === 'รอตัดบิล'
                  ? 'warn'
                  : x.load?.status === 'ตัดบิลบางส่วน'
                    ? 'blue'
                    : x.load?.status === 'เกินจำนวน'
                      ? 'bad'
                      : '';
              const groupDone = g ? g.collectionStatus === 'เก็บครบแล้ว' : x.b.collectionStatus === 'เก็บครบแล้ว';

              return (
                <tr key={x.b.id}>
                  <td>
                    <b>{x.b.billNo}</b>
                    {x.b.legacy && (
                      <div>
                        <span className="pill warn">บิลเก่า</span>
                      </div>
                    )}
                    <div className="muted">id: {x.b.id.slice(-8)}</div>
                  </td>
                  <td>{niceDate(x.b.date)}</td>
                  <td>
                    {x.loadLabel}
                    {x.load && (
                      <div className="muted">
                        ขึ้นรถ {fmtNum(x.load.totalKg)} · ตัดแล้ว {fmtNum(x.load.billedKg)} · เหลือ{' '}
                        {fmtNum(x.load.remainingKg)} กก. ·{' '}
                        <span className={`pill ${loadPill}`}>{x.load.status}</span>
                      </div>
                    )}
                  </td>
                  <td>{x.productLabel}</td>
                  <td>{x.customerLabel}</td>
                  <td className="right">
                    {fmtNum(x.b.weightKg)}
                    <div className="muted">{moneyShort(x.b.pricePerKg)} /กก.</div>
                  </td>
                  <td className="right">
                    <b>{money(x.b.totalAmount)}</b>
                  </td>
                  <td>
                    {x.b.totalAmount <= 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      <>
                        <span className={`pill ${colPill}`}>{x.b.collectionStatus}</span>
                        <div className="muted">
                          เก็บ {moneyShort(x.b.paidAmount)} · ค้าง{' '}
                          {moneyShort(Math.max(0, x.b.outstandingAmount))}
                        </div>
                        {g && g.items.length > 1 && (
                          <div className="muted">
                            กลุ่ม {g.items.length} รายการ · ค้างกลุ่ม {moneyShort(Math.max(0, g.outstandingAmount))}
                          </div>
                        )}
                      </>
                    )}
                  </td>
                  <td>{x.b.note || '—'}</td>
                  <td>
                    <div className="quick-actions">
                      {!groupDone && x.b.totalAmount > 0 && (
                        <button
                          type="button"
                          className="v4-btn small"
                          onClick={() => onGoCollect(x.b.billNo, x.b.date)}
                        >
                          เก็บเงิน
                        </button>
                      )}
                      {x.b.legacy ? (
                        <button
                          type="button"
                          className="v4-btn secondary small"
                          onClick={() => onEditLegacyBill(x.b.id)}
                        >
                          แก้ไข
                        </button>
                      ) : (
                        x.load && (
                          <button
                            type="button"
                            className="v4-btn secondary small"
                            onClick={() => onOpenBillModal(x.load!.id, x.b)}
                          >
                            แก้ไข
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        className="v4-btn danger small"
                        onClick={() => setDeleteTarget(x.b)}
                      >
                        ลบ
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5}>
                <b>รวม {rows.length} transaction</b>
              </td>
              <td className="right">
                <b>{fmtNum(sKg)} กก.</b>
              </td>
              <td className="right">
                <b>{money(sTotal)}</b>
              </td>
              <td colSpan={3} className="muted">
                เก็บแล้ว {moneyShort(sGot)} · ค้าง {moneyShort(sRem)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    );
  };

  const renderGroupedByLoad = () => {
    if (txRows.length === 0) {
      return <div className="empty">ไม่พบรายการตัดบิลตามเงื่อนไข</div>;
    }
    const groupedMap = new Map<string, { load: NonNullable<(typeof txRows)[number]['load']>; items: typeof txRows }>();
    const legacyItems: typeof txRows = [];

    for (const x of txRows) {
      if (x.b.legacy || !x.load) {
        legacyItems.push(x);
      } else {
        const entry = groupedMap.get(x.load.id) || { load: x.load, items: [] };
        entry.items.push(x);
        groupedMap.set(x.load.id, entry);
      }
    }

    const groups = [...groupedMap.values()].sort((a, b) =>
      (b.load.date || '').localeCompare(a.load.date || '')
    );

    return (
      <div>
        {groups.map(({ load, items }) => {
          const sumKg = items.reduce((s, x) => s + Number(x.b.weightKg || 0), 0);
          const sumTotal = items.reduce((s, x) => s + Number(x.b.totalAmount || 0), 0);
          const stPill =
            load.status === 'รอตัดบิล'
              ? 'warn'
              : load.status === 'ตัดบิลบางส่วน'
                ? 'blue'
                : load.status === 'เกินจำนวน'
                  ? 'bad'
                  : '';

          return (
            <div key={load.id} className="tx-group">
              <div className="tx-group-head">
                <div>
                  <h3>
                    🚚 ขึ้นรถ {niceDate(load.date)} ·{' '}
                    {productMap.get(load.productId)?.name || 'ไม่พบสินค้า'}
                  </h3>
                  <div className="muted">
                    {load.loadType === 'ส่งลูกค้า' ? 'ขึ้นรถ-ส่งลูกค้า' : load.loadType}
                    {load.customerId ? ` · ลูกค้า ${customerMap.get(load.customerId)?.name || '-'}` : ''}
                    {load.vehicle ? ` · รถ ${load.vehicle}` : ''}
                  </div>
                </div>
                <div className="right">
                  <div>
                    ขึ้นรถ <b>{fmtNum(load.totalKg)}</b> · ตัดแล้ว <b>{fmtNum(load.billedKg)}</b> · เหลือ{' '}
                    <b>{fmtNum(load.remainingKg)}</b>
                  </div>
                  <div style={{ marginTop: 4 }}>
                    <span className={`pill ${stPill}`}>{load.status}</span>{' '}
                    <span className="pill blue">{items.length} transaction</span>{' '}
                    <span className="pill">
                      {moneyShort(sumTotal)} · {fmtNum(sumKg)} กก.
                    </span>
                  </div>
                  {load.status !== 'ตัดบิลครบ' && (
                    <div className="quick-actions" style={{ marginTop: 6, justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="v4-btn small"
                        onClick={() => onOpenBillModal(load.id)}
                      >
                        ตัดบิลเพิ่ม
                      </button>
                    </div>
                  )}
                </div>
              </div>
              {renderFlatTable(items)}
            </div>
          );
        })}

        {legacyItems.length > 0 && (
          <div className="tx-group">
            <div className="tx-group-head">
              <div>
                <h3>📜 บิลค้างเก่า / ไม่ผูกขึ้นรถ</h3>
              </div>
              <div className="right">
                <span className="pill warn">{legacyItems.length} transaction</span>{' '}
                <span className="pill">
                  {moneyShort(legacyItems.reduce((s, x) => s + Number(x.b.totalAmount || 0), 0))} บาท
                </span>
              </div>
            </div>
            {renderFlatTable(legacyItems)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <FlowBar active="billing" onNavigate={(p) => onNavigate(p)} />

      <div className="notice">
        แสดง <b>แต่ละ transaction การตัดบิล</b> · ตัวกรองเป็น multi-select
      </div>

      <div className="cards">
        <div className="card">
          <div className="stat-label">Transaction ทั้งหมด</div>
          <div className="stat">{data.bills.length}</div>
        </div>
        <div className="card">
          <div className="stat-label">น้ำหนักตัดบิล</div>
          <div className="stat" style={{ fontSize: 22 }}>
            {fmtNum(allKg)} กก.
          </div>
        </div>
        <div className="card">
          <div className="stat-label">ยอดตัดบิล</div>
          <div className="stat" style={{ fontSize: 22 }}>
            {money(allTotal)}
          </div>
        </div>
        <div className="card">
          <div className="stat-label">ทางลัด</div>
          <div className="quick-actions" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="v4-btn small"
              onClick={() => onNavigate('billing')}
            >
              ไปตัดบิล
            </button>
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={handleExportAllBillsCsv}
            >
              CSV บิล
            </button>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="section-head">
          <h2>รายการตัดบิล · แต่ละ transaction</h2>
          <div className="quick-actions no-print">
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={handleExportFilteredCsv}
            >
              ส่งออกตามตัวกรอง
            </button>
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => window.print()}
            >
              พิมพ์
            </button>
          </div>
        </div>

        <div className="toolbar no-print">
          <input
            placeholder="ค้นหาเลขบิล / ลูกค้า / สินค้า / รถ"
            style={{ minWidth: 200 }}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(coerceDateInputValue(e.target.value))}
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(coerceDateInputValue(e.target.value))}
          />
          <MultiSelect
            options={data.products.map((p) => ({ value: p.id, label: p.name }))}
            selected={productIds}
            onChange={setProductIds}
            allLabel="ทุกสินค้า"
          />
          <MultiSelect
            options={data.customers.map((c) => ({ value: c.id, label: c.name }))}
            selected={customerIds}
            onChange={setCustomerIds}
            allLabel="ทุกลูกค้า"
          />
          <MultiSelect
            options={[
              { value: 'pending', label: 'ค้างเก็บ' },
              { value: 'partial', label: 'เก็บบางส่วน' },
              { value: 'done', label: 'เก็บครบ' },
              { value: 'na', label: 'ไม่ต้องเก็บ' },
            ]}
            selected={collectSts}
            onChange={setCollectSts}
            allLabel="ทุกสถานะเก็บ"
          />
          <MultiSelect
            options={[
              { value: 'load', label: 'จากขึ้นรถ' },
              { value: 'legacy', label: 'บิลค้างเก่า' },
            ]}
            selected={sources}
            onChange={setSources}
            allLabel="ทุกแหล่ง"
          />
          <select
            value={viewMode}
            onChange={(e) => setViewMode(e.target.value as 'flat' | 'byLoad')}
          >
            <option value="flat">แบบรายการ</option>
            <option value="byLoad">จัดกลุ่มตามขึ้นรถ</option>
          </select>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={handleClearFilters}
          >
            ล้างตัวกรอง
          </button>
        </div>

        <div className="cards" style={{ margin: '0 0 12px' }}>
          <div className="card">
            <div className="stat-label">จำนวน transaction</div>
            <div className="stat" style={{ fontSize: 22 }}>
              {txRows.length}
            </div>
          </div>
          <div className="card">
            <div className="stat-label">น้ำหนักรวม</div>
            <div className="stat" style={{ fontSize: 22 }}>
              {fmtNum(filtKg)} กก.
            </div>
          </div>
          <div className="card">
            <div className="stat-label">ยอดตัดบิล</div>
            <div className="stat" style={{ fontSize: 22 }}>
              {money(filtTotal)}
            </div>
          </div>
          <div className="card">
            <div className="stat-label">เก็บแล้ว / ค้าง</div>
            <div className="stat" style={{ fontSize: 18 }}>
              {moneyShort(filtGot)}
            </div>
            <div className="stat-sub">ค้าง {money(filtRemain)}</div>
          </div>
        </div>

        {viewMode === 'byLoad' ? renderGroupedByLoad() : renderFlatTable(txRows)}
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="ยืนยันลบบิล"
        message={`ต้องการลบบิลเลขที่ ${deleteTarget?.billNo || ''} (${deleteTarget ? money(deleteTarget.totalAmount) : ''}) ใช่หรือไม่?`}
        confirmLabel="ลบบิล"
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDeleteBill}
      />
    </div>
  );
};
