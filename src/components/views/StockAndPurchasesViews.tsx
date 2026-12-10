import React, { useMemo, useState } from 'react';
import type { MenuId, Purchase, ShopData } from '../../types/shop';
import { api } from '../../services/apiClient';
import {
  coerceDateInputValue,
  computeLoadsWithStatus,
  computeStockSummaries,
  downloadCsvRows,
  fmtNum,
  getTodayISO,
  money,
  moneyShort,
  niceDate,
  normalizeDateISO,
} from '../../utils/calculations';
import { ConfirmModal, FlowBar, MultiSelect, type ToastMessage } from '../ui/CommonUI';

interface StockBalanceViewProps {
  data: ShopData;
  onNavigate: (menu: MenuId, productId?: string) => void;
}

export const StockBalanceView: React.FC<StockBalanceViewProps> = ({ data, onNavigate }) => {
  const stocks = useMemo(
    () => computeStockSummaries(data.products, data.purchases, data.loads, data.claims),
    [data]
  );
  const loadsWithStatus = useMemo(
    () => computeLoadsWithStatus(data.loads, data.bills),
    [data.loads, data.bills]
  );

  const loadKg = data.loads.reduce((s, r) => s + Number(r.totalKg || 0), 0);
  const billedTotalKg = data.bills.reduce((s, r) => s + Number(r.weightKg || 0), 0);
  const openKg = loadsWithStatus
    .filter((l) => l.remainingKg > 0.0005)
    .reduce((s, l) => s + l.remainingKg, 0);
  const expenses = data.expenses.reduce((s, r) => s + Number(r.amount || 0), 0);

  const handleExportStock = () => {
    const rows: (string | number)[][] = [
      ['สินค้า', 'คงเหลือ กก.', 'กก.ต่อหน่วย'],
      ...stocks.map((s) => [s.productName, s.remainingKg, s.unitKg]),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `stock-${getTodayISO()}.csv`);
  };

  return (
    <div>
      <FlowBar active="stock" onNavigate={(p) => onNavigate(p)} />

      <div className="panel">
        <div className="section-head">
          <h2>สต็อกในร้าน</h2>
          <div className="quick-actions">
            <button
              type="button"
              className="v4-btn"
              onClick={() => onNavigate('loads')}
            >
              ไปขึ้นรถ (ตัดสต็อก)
            </button>
            <button
              type="button"
              className="v4-btn secondary"
              onClick={handleExportStock}
            >
              ส่งออก CSV
            </button>
          </div>
        </div>

        <div className="notice">
          สูตร: <b>ซื้อ − ขึ้นรถ − เคลมที่ตัดสต็อก</b>
        </div>

        <div className="table-wrap">
          <table className="v4-table">
            <thead>
              <tr>
                <th>สินค้า</th>
                <th className="right">คงเหลือ (กก.)</th>
                <th className="right">เทียบหน่วย*</th>
                <th>สถานะ</th>
                <th>ไปยัง</th>
              </tr>
            </thead>
            <tbody>
              {stocks.length === 0 ? (
                <tr>
                  <td colSpan={5} className="empty">
                    ยังไม่มีสินค้า
                  </td>
                </tr>
              ) : (
                stocks.map((s) => (
                  <tr key={s.productId}>
                    <td>{s.productName}</td>
                    <td className="right">
                      <b>{fmtNum(s.remainingKg)}</b>
                    </td>
                    <td className="right">
                      {s.unitKg ? `${fmtNum(s.remainingKg / s.unitKg)} หน่วย` : '—'}
                    </td>
                    <td>
                      {s.remainingKg < 0 ? (
                        <span className="pill bad">ติดลบ</span>
                      ) : s.remainingKg === 0 ? (
                        <span className="pill warn">หมด</span>
                      ) : (
                        <span className="pill">มีสินค้า</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="v4-btn small"
                        onClick={() => onNavigate('loads', s.productId)}
                      >
                        ไปขึ้นรถ (ตัดสต็อก)
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="cards">
        <div className="card">
          <div className="stat-label">ขึ้นรถสะสม</div>
          <div className="stat" style={{ fontSize: 22 }}>
            {fmtNum(loadKg)} กก.
          </div>
        </div>
        <div className="card">
          <div className="stat-label">ตัดบิลแล้ว</div>
          <div className="stat" style={{ fontSize: 22 }}>
            {fmtNum(billedTotalKg)} กก.
          </div>
        </div>
        <div className="card">
          <div className="stat-label">รอตัดบิล</div>
          <div className="stat" style={{ fontSize: 22 }}>
            {fmtNum(openKg)} กก.
          </div>
        </div>
        <div className="card">
          <div className="stat-label">ค่าใช้จ่ายอื่นๆ</div>
          <div className="stat" style={{ fontSize: 22 }}>
            {money(expenses)}
          </div>
        </div>
      </div>
    </div>
  );
};

interface PurchasesViewProps {
  data: ShopData;
  onNavigate: (menu: MenuId) => void;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const PurchasesView: React.FC<PurchasesViewProps> = ({
  data,
  onNavigate,
  onRefresh,
  notify,
}) => {
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const supplierMap = useMemo(() => new Map(data.suppliers.map((s) => [s.id, s])), [data.suppliers]);

  // Inline Form state (V4 .grid2)
  const [editId, setEditId] = useState<string | null>(null);
  const [date, setDate] = useState(getTodayISO());
  const [productId, setProductId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [unitType, setUnitType] = useState<'kg' | 'sack' | 'crate'>('kg');
  const [qty, setQty] = useState('');
  const [unitKg, setUnitKg] = useState('');
  const [pricePerKg, setPricePerKg] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  // Filters
  const [filterText, setFilterText] = useState('');
  const [filterDate, setFilterDate] = useState('');
  const [filterProducts, setFilterProducts] = useState<string[]>([]);
  const [filterSuppliers, setFilterSuppliers] = useState<string[]>([]);

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState<Purchase | null>(null);
  const [fixYearDate, setFixYearDate] = useState(getTodayISO());
  const [fixYearConfirmOpen, setFixYearConfirmOpen] = useState(false);
  const [fixingYear, setFixingYear] = useState(false);

  const legacyYearPurchases = useMemo(
    () => data.purchases.filter((p) => (p.date || '') < '2010-01-01'),
    [data.purchases]
  );

  const resetForm = () => {
    setEditId(null);
    setDate(getTodayISO());
    setProductId('');
    setSupplierId('');
    setUnitType('kg');
    setQty('');
    setUnitKg('');
    setPricePerKg('');
    setNote('');
  };

  const startEdit = (p: Purchase) => {
    setEditId(p.id);
    setDate(normalizeDateISO(p.date));
    setProductId(p.productId);
    setSupplierId(p.supplierId);
    const isKg = Number(p.unitKg || 1) === 1;
    setUnitType(isKg ? 'kg' : 'sack');
    setQty(String(p.qty));
    setUnitKg(isKg ? '' : String(p.unitKg));
    setPricePerKg(String(p.pricePerKg));
    setNote(p.note || '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const qtyNum = Number(qty);
    const uKg = unitType === 'kg' ? 1 : Number(unitKg);
    const priceNum = Number(pricePerKg);

    if (!productId || !supplierId) {
      notify('error', 'กรุณาเลือกสินค้าและ Supplier');
      return;
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      notify('error', 'จำนวนหน่วยต้องมากกว่า 0');
      return;
    }
    if (unitType !== 'kg' && (!Number.isFinite(uKg) || uKg <= 0)) {
      notify('error', 'กรุณาระบุกิโลกรัมต่อกระสอบ/ลัง');
      return;
    }
    if (!Number.isFinite(priceNum) || priceNum < 0) {
      notify('error', 'ต้นทุนต่อกิโลกรัมไม่ถูกต้อง');
      return;
    }

    setBusy(true);
    try {
      const payload = {
        date: normalizeDateISO(date),
        productId,
        supplierId,
        qty: qtyNum,
        unitKg: uKg,
        pricePerKg: priceNum,
        note: note.trim(),
      };
      if (editId) {
        await api.updatePurchase(editId, payload);
        notify('success', 'แก้ไขรายการซื้อเรียบร้อยแล้ว');
      } else {
        await api.createPurchase(payload);
        notify('success', 'บันทึกรายการซื้อเรียบร้อยแล้ว');
      }
      resetForm();
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'บันทึกรายการซื้อไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.deletePurchase(deleteTarget.id);
      notify('success', 'ลบรายการซื้อเรียบร้อยแล้ว');
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkFixYear = async () => {
    if (legacyYearPurchases.length === 0) return;
    const targetDate = normalizeDateISO(fixYearDate);
    setFixingYear(true);
    try {
      for (const p of legacyYearPurchases) {
        await api.updatePurchase(p.id, { date: targetDate });
      }
      setFixYearConfirmOpen(false);
      notify(
        'success',
        `อัปเดตวันที่เป็น ${niceDate(targetDate)} เรียบร้อย ${legacyYearPurchases.length} รายการบน Google Sheets`
      );
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'อัปเดตวันที่ไม่สำเร็จ');
    } finally {
      setFixingYear(false);
    }
  };

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return [...data.purchases]
      .filter((r) => {
        if (filterDate && r.date !== filterDate) return false;
        if (filterProducts.length > 0 && !filterProducts.includes(r.productId)) return false;
        if (filterSuppliers.length > 0 && !filterSuppliers.includes(r.supplierId)) return false;
        if (q) {
          const pName = productMap.get(r.productId)?.name || '';
          const sName = supplierMap.get(r.supplierId)?.name || '';
          if (!`${pName} ${sName} ${r.note || ''}`.toLowerCase().includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [data.purchases, filterDate, filterProducts, filterSuppliers, filterText, productMap, supplierMap]);

  const handleExportCsv = () => {
    const rows: (string | number)[][] = [
      ['วันที่', 'สินค้า', 'Supplier', 'จำนวน', 'หน่วย', 'กก.', 'ต้นทุน/กก.', 'ยอดรวม', 'หมายเหตุ'],
      ...data.purchases.map((r) => [
        r.date || '',
        productMap.get(r.productId)?.name || 'ไม่พบสินค้า',
        supplierMap.get(r.supplierId)?.name || '-',
        r.qty,
        r.unitKg === 1 ? 'kg' : 'หน่วย',
        r.totalKg,
        r.pricePerKg,
        r.totalAmount,
        r.note || '',
      ]),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `purchases-${getTodayISO()}.csv`);
  };

  return (
    <div>
      <FlowBar active="purchases" onNavigate={(p) => onNavigate(p)} />

      <div className="grid2">
        <div className="panel">
          <h2>{editId ? 'แก้ไข' : 'เพิ่ม'}รายการซื้อ</h2>
          <form className="form-grid" onSubmit={handleSubmit}>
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
              <label>Supplier *</label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                required
              >
                <option value="">เลือก Supplier</option>
                {data.suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>หน่วย *</label>
              <select
                value={unitType}
                onChange={(e) => {
                  const next = e.target.value as 'kg' | 'sack' | 'crate';
                  setUnitType(next);
                  if (next === 'kg') setUnitKg('');
                  else if (!unitKg) {
                    const prod = productMap.get(productId);
                    if (prod?.unitKg) setUnitKg(String(prod.unitKg));
                  }
                }}
              >
                <option value="kg">กิโลกรัม</option>
                <option value="sack">กระสอบ</option>
                <option value="crate">ลัง</option>
              </select>
            </div>
            <div className="field">
              <label>จำนวนหน่วย *</label>
              <input
                type="number"
                min="0.001"
                step="0.001"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>กก. ต่อกระสอบ/ลัง</label>
              <input
                type="number"
                min="0.001"
                step="0.001"
                value={unitType === 'kg' ? '1' : unitKg}
                disabled={unitType === 'kg'}
                required={unitType !== 'kg'}
                onChange={(e) => setUnitKg(e.target.value)}
              />
            </div>
            <div className="field">
              <label>ต้นทุนต่อกก. (บาท) *</label>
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
                {busy ? 'กำลังบันทึก...' : 'บันทึกซื้อ'}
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
            <h2>ประวัติซื้อ</h2>
            <span className="pill">{data.purchases.length} รายการ</span>
          </div>
          <div className="toolbar">
            <input
              placeholder="ค้นหาสินค้า / supplier"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
            <input
              type="date"
              value={filterDate}
              onChange={(e) => setFilterDate(coerceDateInputValue(e.target.value))}
            />
            <MultiSelect
              options={data.products.map((p) => ({ value: p.id, label: p.name }))}
              selected={filterProducts}
              onChange={setFilterProducts}
              allLabel="ทุกสินค้า"
            />
            <MultiSelect
              options={data.suppliers.map((s) => ({ value: s.id, label: s.name }))}
              selected={filterSuppliers}
              onChange={setFilterSuppliers}
              allLabel="ทุก Supplier"
            />
            <button
              type="button"
              className="v4-btn secondary"
              onClick={handleExportCsv}
            >
              ส่งออก CSV
            </button>
          </div>

          {legacyYearPurchases.length > 0 && (
            <div className="notice warn" style={{ marginBottom: 12 }}>
              <div>
                พบ <b>{legacyYearPurchases.length}</b> รายการที่วันที่ใน Google Sheets เป็นปีเก่า
                (เช่น <b>1/1/2543</b> จากยอดสต็อกยกมาอัตโนมัติ) — หากต้องการเปลี่ยนเป็นวันที่ปัจจุบันหรือวันที่เริ่มต้นรอบใหม่
                สามารถแก้บน Google Sheets ได้ที่นี่:
              </div>
              <div className="toolbar" style={{ marginTop: 8, marginBottom: 0 }}>
                <input
                  type="date"
                  value={fixYearDate}
                  onChange={(e) => setFixYearDate(coerceDateInputValue(e.target.value))}
                />
                <span className="muted">
                  ({niceDate(normalizeDateISO(fixYearDate))} พ.ศ.)
                </span>
                <button
                  type="button"
                  className="v4-btn small"
                  disabled={fixingYear}
                  onClick={() => setFixYearConfirmOpen(true)}
                >
                  {fixingYear
                    ? 'กำลังอัปเดต...'
                    : `อัปเดตวันที่ ${legacyYearPurchases.length} รายการบน Google Sheets`}
                </button>
              </div>
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="empty">ยังไม่มีรายการซื้อ</div>
          ) : (
            <div className="table-wrap">
              <table className="v4-table">
                <thead>
                  <tr>
                    <th>วันที่</th>
                    <th>สินค้า</th>
                    <th>Supplier</th>
                    <th className="right">จำนวน</th>
                    <th className="right">ต้นทุน/กก.</th>
                    <th className="right">ยอดรวม</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => {
                    const unitLabel = Number(r.unitKg) === 1 ? 'กก.' : `× ${r.unitKg} กก.`;
                    return (
                      <tr key={r.id}>
                        <td>{niceDate(r.date)}</td>
                        <td>
                          {productMap.get(r.productId)?.name || 'ไม่พบสินค้า'}
                          {r.note && <div className="muted">{r.note}</div>}
                        </td>
                        <td>{supplierMap.get(r.supplierId)?.name || '-'}</td>
                        <td className="right">
                          {fmtNum(r.qty)} {unitLabel}
                          <div className="muted">= {fmtNum(r.totalKg)} กก.</div>
                        </td>
                        <td className="right">{moneyShort(r.pricePerKg)}</td>
                        <td className="right">
                          <b>{money(r.totalAmount)}</b>
                        </td>
                        <td>
                          <div className="quick-actions">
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
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="ยืนยันลบรายการซื้อ"
        message={`คุณต้องการลบรายการซื้อ ${deleteTarget ? productMap.get(deleteTarget.productId)?.name || '' : ''} (${deleteTarget ? fmtNum(deleteTarget.totalKg) : 0} กก.) ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
      />

      <ConfirmModal
        open={fixYearConfirmOpen}
        title="ยืนยันแก้ปีรายการบน Google Sheets"
        message={`ต้องการเปลี่ยนวันที่ของรายการซื้อปีเก่า (${legacyYearPurchases.length} รายการ) เป็นวันที่ ${niceDate(normalizeDateISO(fixYearDate))} บน Google Sheets ใช่หรือไม่?`}
        confirmLabel="ยืนยันอัปเดต"
        variant="warning"
        busy={fixingYear}
        onCancel={() => setFixYearConfirmOpen(false)}
        onConfirm={handleBulkFixYear}
      />
    </div>
  );
};
