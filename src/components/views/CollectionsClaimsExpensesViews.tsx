import React, { useEffect, useMemo, useState } from 'react';
import type {
  Claim,
  ClaimStatus,
  Collection,
  CollectionMethod,
  CollectionStatus,
  Expense,
  MenuId,
  ShopData,
} from '../../types/shop';
import { ApiError, api } from '../../services/apiClient';
import {
  coerceDateInputValue,
  computeBillGroups,
  computeBillsWithCollections,
  downloadCsvRows,
  fmtNum,
  getReportRange,
  getTodayISO,
  money,
  moneyShort,
  niceDate,
  normalizeDateISO,
  parseYMD,
  toYMD,
  type ReportRangeMode,
} from '../../utils/calculations';
import { ConfirmModal, FlowBar, MultiSelect, type ToastMessage } from '../ui/CommonUI';

const PAY_METHODS: CollectionMethod[] = ['สด', 'โอน', 'เช็ค'];

/* ===== Collections View (เก็บเงินตามบิล + คีย์บิลค้างเก่า + รายงานเก็บเงิน) ===== */
interface CollectionsViewProps {
  data: ShopData;
  prefillBill: { billNo: string; billDate: string } | null;
  editingLegacyBillId: string | null;
  onClearPrefill: () => void;
  onClearEditingLegacyBill: () => void;
  onNavigate: (menu: MenuId) => void;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const CollectionsView: React.FC<CollectionsViewProps> = ({
  data,
  prefillBill,
  editingLegacyBillId,
  onClearPrefill,
  onClearEditingLegacyBill,
  onNavigate,
  onRefresh,
  notify,
}) => {
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const customerMap = useMemo(() => new Map(data.customers.map((c) => [c.id, c])), [data.customers]);
  const billMap = useMemo(() => new Map(data.bills.map((b) => [b.id, b])), [data.bills]);

  const billsWithCol = useMemo(
    () => computeBillsWithCollections(data.bills, data.collections),
    [data.bills, data.collections]
  );
  const billGroups = useMemo(() => computeBillGroups(billsWithCol), [billsWithCol]);

  const groupMetaMap = useMemo(() => {
    const map = new Map<
      string,
      {
        group: (typeof billGroups)[number];
        customerLabel: string;
        productSummary: string;
        hasLegacy: boolean;
      }
    >();
    for (const g of billGroups) {
      const custNames = Array.from(
        new Set(g.items.map((it) => customerMap.get(it.customerId)?.name).filter(Boolean))
      );
      const customerLabel = custNames.length > 0 ? custNames.join(', ') : '—';
      const productSummary = g.items
        .map((it) => {
          const pName = it.productId
            ? productMap.get(it.productId)?.name || 'ไม่พบสินค้า'
            : it.legacy
              ? 'บิลเก่า'
              : '—';
          return `${pName} ${fmtNum(it.weightKg)} กก. (${moneyShort(it.totalAmount)})`;
        })
        .join(' · ');
      const hasLegacy = g.items.some((it) => it.legacy);
      map.set(g.groupKey, { group: g, customerLabel, productSummary, hasLegacy });
    }
    return map;
  }, [billGroups, customerMap, productMap]);

  const collectableGroups = useMemo(
    () =>
      billGroups
        .filter((g) => g.totalAmount > 0 && g.collectionStatus !== 'เก็บครบแล้ว')
        .sort(
          (a, b) =>
            (a.date || '').localeCompare(b.date || '') ||
            a.billNo.localeCompare(b.billNo, 'th')
        ),
    [billGroups]
  );

  // Selected bill group & collection form state
  const [selectedGroupKey, setSelectedGroupKey] = useState<string>('');
  const [billSearch, setBillSearch] = useState('');
  const [editColId, setEditColId] = useState<string | null>(null);
  const [colDate, setColDate] = useState(getTodayISO());
  const [colAmount, setColAmount] = useState('');
  const [colMethod, setColMethod] = useState<CollectionMethod>('สด');
  const [colStatus, setColStatus] = useState<CollectionStatus>('เก็บแล้ว');
  const [colNote, setColNote] = useState('');
  const [colBusy, setColBusy] = useState(false);
  const [overpayConfirmOpen, setOverpayConfirmOpen] = useState(false);

  // Legacy bill form state
  const [legacyEditId, setLegacyEditId] = useState<string | null>(null);
  const [legacyDate, setLegacyDate] = useState(getTodayISO());
  const [legacyBillNo, setLegacyBillNo] = useState('');
  const [legacyCustomerId, setLegacyCustomerId] = useState('');
  const [legacyProductId, setLegacyProductId] = useState('');
  const [legacyKg, setLegacyKg] = useState('');
  const [legacyTotal, setLegacyTotal] = useState('');
  const [legacyNote, setLegacyNote] = useState('คีย์บิลเก่า');
  const [legacyBusy, setLegacyBusy] = useState(false);

  // History filters
  const [colFilterText, setColFilterText] = useState('');
  const [colFilterDate, setColFilterDate] = useState('');
  const [colMethodsFilter, setColMethodsFilter] = useState<string[]>([]);
  const [colStatusFilter, setColStatusFilter] = useState<string[]>([]);
  const [deleteColTarget, setDeleteColTarget] = useState<Collection | null>(null);

  // Collection Report controls
  const [reportMode, setReportMode] = useState<ReportRangeMode>('week');
  const [reportAnchor, setReportAnchor] = useState(getTodayISO());

  // Apply prefill bill
  useEffect(() => {
    if (prefillBill) {
      const target = billGroups.find(
        (g) => g.billNo === prefillBill.billNo && g.date === prefillBill.billDate
      );
      if (target) {
        setSelectedGroupKey(target.groupKey);
        if (!editColId && target.outstandingAmount > 0) {
          setColAmount(String(target.outstandingAmount));
        }
      }
      onClearPrefill();
    }
  }, [prefillBill, billGroups, editColId, onClearPrefill]);

  // Apply editingLegacyBillId
  useEffect(() => {
    if (editingLegacyBillId) {
      const b = data.bills.find((x) => x.id === editingLegacyBillId && x.legacy);
      if (b) {
        setLegacyEditId(b.id);
        setLegacyDate(normalizeDateISO(b.date));
        setLegacyBillNo(b.billNo);
        setLegacyCustomerId(b.customerId || '');
        setLegacyProductId(b.productId || '');
        setLegacyKg(b.weightKg ? String(b.weightKg) : '');
        setLegacyTotal(String(b.totalAmount));
        setLegacyNote(b.note || 'คีย์บิลเก่า');
      }
      onClearEditingLegacyBill();
    }
  }, [editingLegacyBillId, data.bills, onClearEditingLegacyBill]);

  const selectedMeta = selectedGroupKey ? groupMetaMap.get(selectedGroupKey) || null : null;

  const pickerList = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    const list = collectableGroups.filter((g) => {
      if (!q) return true;
      const meta = groupMetaMap.get(g.groupKey);
      return `${g.billNo} ${meta?.customerLabel || ''} ${meta?.productSummary || ''}`
        .toLowerCase()
        .includes(q);
    });
    if (selectedGroupKey && !list.some((g) => g.groupKey === selectedGroupKey)) {
      const sel = groupMetaMap.get(selectedGroupKey)?.group;
      if (sel) list.unshift(sel);
    }
    return list;
  }, [collectableGroups, billSearch, selectedGroupKey, groupMetaMap]);

  const handleSelectGroup = (key: string) => {
    setSelectedGroupKey(key);
    const meta = groupMetaMap.get(key);
    if (!editColId && meta) {
      setColAmount(meta.group.outstandingAmount > 0 ? String(meta.group.outstandingAmount) : '');
    }
  };

  const resetColForm = () => {
    setEditColId(null);
    setSelectedGroupKey('');
    setColDate(getTodayISO());
    setColAmount('');
    setColMethod('สด');
    setColStatus('เก็บแล้ว');
    setColNote('');
  };

  const startEditCol = (c: Collection) => {
    setEditColId(c.id);
    setColDate(normalizeDateISO(c.date));
    setColAmount(String(c.amount));
    setColMethod(c.method);
    setColStatus(c.status);
    setColNote(c.note || '');
    const grp = billGroups.find((g) => g.items.some((it) => it.id === c.billId));
    if (grp) setSelectedGroupKey(grp.groupKey);
  };

  const submitCollection = async (confirmOverpay: boolean) => {
    const amt = Number(colAmount);
    if (!selectedMeta && !editColId) {
      notify('error', 'กรุณาเลือกบิลก่อน');
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('error', 'จำนวนเงินต้องมากกว่า 0');
      return;
    }

    setColBusy(true);
    try {
      if (editColId) {
        const old = data.collections.find((x) => x.id === editColId);
        const bill =
          (old && billMap.get(old.billId)) || selectedMeta?.group.items[0] || null;
        if (!bill) {
          notify('error', 'ไม่พบบิลที่อ้างอิง');
          return;
        }
        await api.updateCollection(editColId, {
          date: normalizeDateISO(colDate),
          billId: bill.id,
          billNo: bill.billNo,
          billDate: bill.date,
          customerId: bill.customerId || '',
          productId: bill.productId || '',
          amount: amt,
          method: colMethod,
          status: colStatus,
          note: colNote.trim(),
        });
        notify('success', 'แก้ไขรายการเก็บเงินเรียบร้อยแล้ว');
      } else if (selectedMeta) {
        const firstBill = selectedMeta.group.items[0];
        await api.createCollection({
          date: normalizeDateISO(colDate),
          billId: firstBill.id,
          billNo: selectedMeta.group.billNo,
          billDate: selectedMeta.group.date,
          customerId: firstBill.customerId || '',
          productId: firstBill.productId || '',
          amount: amt,
          method: colMethod,
          status: colStatus,
          note: colNote.trim(),
          useFifoGroup: colStatus === 'เก็บแล้ว',
          confirmOverpay,
        });
        notify('success', 'บันทึกเก็บเงินเรียบร้อยแล้ว');
      }
      setOverpayConfirmOpen(false);
      resetColForm();
      await onRefresh();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.requiresConfirmation && !confirmOverpay) {
        setOverpayConfirmOpen(true);
      } else {
        notify('error', (err as Error).message || 'บันทึกเก็บเงินไม่สำเร็จ');
      }
    } finally {
      setColBusy(false);
    }
  };

  const resetLegacyForm = () => {
    setLegacyEditId(null);
    setLegacyDate(getTodayISO());
    setLegacyBillNo('');
    setLegacyCustomerId('');
    setLegacyProductId('');
    setLegacyKg('');
    setLegacyTotal('');
    setLegacyNote('คีย์บิลเก่า');
  };

  const handleSaveLegacyBill = async (e: React.FormEvent) => {
    e.preventDefault();
    const total = Number(legacyTotal);
    const kg = legacyKg.trim() ? Number(legacyKg) : 0;
    if (!legacyBillNo.trim()) {
      notify('error', 'กรุณาระบุเลขที่บิล');
      return;
    }
    if (!Number.isFinite(total) || total <= 0) {
      notify('error', 'ยอดบิลค้างต้องมากกว่า 0');
      return;
    }

    setLegacyBusy(true);
    try {
      const payload = {
        date: normalizeDateISO(legacyDate),
        billNo: legacyBillNo.trim(),
        loadId: '',
        customerId: legacyCustomerId,
        productId: legacyProductId,
        weightKg: Number.isFinite(kg) && kg >= 0 ? kg : 0,
        pricePerKg: 0,
        totalAmount: total,
        note: legacyNote.trim() || 'คีย์บิลเก่า',
        legacy: true,
      };
      let savedBill;
      if (legacyEditId) {
        savedBill = await api.updateBill(legacyEditId, payload);
        notify('success', `แก้ไขบิลค้างเก่า ${savedBill.billNo} เรียบร้อยแล้ว`);
      } else {
        savedBill = await api.createBill(payload);
        notify('success', `เพิ่มบิลค้างเก่า ${savedBill.billNo} เรียบร้อยแล้ว`);
      }
      resetLegacyForm();
      await onRefresh();
      setPrefillForBill(savedBill.billNo, savedBill.date, savedBill.totalAmount);
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'บันทึกบิลค้างเก่าไม่สำเร็จ');
    } finally {
      setLegacyBusy(false);
    }
  };

  const setPrefillForBill = (billNo: string, billDate: string, amount: number) => {
    const key = `${billNo}__${billDate}`;
    setSelectedGroupKey(key);
    setColAmount(String(amount));
  };

  const handleDeleteCollection = async () => {
    if (!deleteColTarget) return;
    setColBusy(true);
    try {
      await api.deleteCollection(deleteColTarget.id);
      notify('success', 'ลบรายการเก็บเงินเรียบร้อยแล้ว');
      setDeleteColTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบไม่สำเร็จ');
    } finally {
      setColBusy(false);
    }
  };

  const filteredCols = useMemo(() => {
    const q = colFilterText.trim().toLowerCase();
    return [...data.collections]
      .filter((c) => {
        if (colFilterDate && c.date !== colFilterDate) return false;
        if (colMethodsFilter.length > 0 && !colMethodsFilter.includes(c.method)) return false;
        if (colStatusFilter.length > 0 && !colStatusFilter.includes(c.status)) return false;
        if (q) {
          const hay = `${c.billNo || ''} ${customerMap.get(c.customerId)?.name || ''} ${productMap.get(c.productId)?.name || ''} ${c.note || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          (b.date || '').localeCompare(a.date || '') || b.id.localeCompare(a.id)
      );
  }, [
    data.collections,
    colFilterDate,
    colMethodsFilter,
    colStatusFilter,
    colFilterText,
    customerMap,
    productMap,
  ]);

  // Filtered summary
  const filtAll = filteredCols.reduce((s, c) => s + Number(c.amount || 0), 0);
  const filtDone = filteredCols
    .filter((c) => c.status === 'เก็บแล้ว')
    .reduce((s, c) => s + Number(c.amount || 0), 0);
  const filtPend = filteredCols
    .filter((c) => c.status !== 'เก็บแล้ว')
    .reduce((s, c) => s + Number(c.amount || 0), 0);
  const filtByMethod = PAY_METHODS.map((m) => ({
    m,
    amount: filteredCols
      .filter((c) => c.method === m)
      .reduce((s, c) => s + Number(c.amount || 0), 0),
  })).filter((x) => x.amount > 0);

  // Top KPI totals
  const totalCollected = data.collections
    .filter((c) => c.status === 'เก็บแล้ว')
    .reduce((s, c) => s + Number(c.amount || 0), 0);
  const totalPendingCollect = collectableGroups.reduce(
    (s, g) => s + Math.max(0, g.outstandingAmount),
    0
  );
  const totalBillSales = data.bills.reduce((s, b) => s + Number(b.totalAmount || 0), 0);

  // Report range calculations
  const range = useMemo(
    () => getReportRange(reportMode, reportAnchor),
    [reportMode, reportAnchor]
  );
  const colsInRange = useMemo(
    () =>
      data.collections.filter(
        (c) => c.date >= range.start && c.date <= range.end && c.status === 'เก็บแล้ว'
      ),
    [data.collections, range]
  );
  const rangeGot = colsInRange.reduce((s, c) => s + Number(c.amount || 0), 0);
  const rangeCash = colsInRange
    .filter((c) => c.method === 'สด')
    .reduce((s, c) => s + Number(c.amount || 0), 0);
  const rangeTransferCheck = colsInRange
    .filter((c) => c.method === 'โอน' || c.method === 'เช็ค')
    .reduce((s, c) => s + Number(c.amount || 0), 0);

  const shiftReport = (dir: number) => {
    const d = parseYMD(reportAnchor || getTodayISO());
    if (reportMode === 'day') d.setDate(d.getDate() + dir);
    else if (reportMode === 'week') d.setDate(d.getDate() + 7 * dir);
    else d.setMonth(d.getMonth() + dir);
    setReportAnchor(toYMD(d));
  };

  const handleExportColsCsv = () => {
    const rows: (string | number)[][] = [
      ['วันที่', 'เลขที่บิล', 'ลูกค้า', 'สินค้า', 'กก.', 'จำนวนเงิน', 'วิธี', 'สถานะ', 'หมายเหตุ'],
      ...data.collections.map((r) => {
        const b = billMap.get(r.billId);
        return [
          r.date || '',
          r.billNo || '',
          customerMap.get(r.customerId)?.name || '-',
          productMap.get(r.productId)?.name || '-',
          b?.weightKg || 0,
          r.amount,
          r.method || '',
          r.status || '',
          r.note || '',
        ];
      }),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `collections-${getTodayISO()}.csv`);
  };

  const handleExportReportCsv = () => {
    const cols = data.collections.filter(
      (c) => c.date >= range.start && c.date <= range.end
    );
    const rows: (string | number)[][] = [
      ['วันที่', 'เลขที่บิล', 'ลูกค้า', 'สินค้า', 'กก.', 'จำนวนเงิน', 'วิธี', 'สถานะ', 'หมายเหตุ'],
      ...cols.map((c) => {
        const b = billMap.get(c.billId);
        return [
          c.date,
          c.billNo,
          customerMap.get(c.customerId)?.name || '-',
          productMap.get(c.productId)?.name || '-',
          b?.weightKg || 0,
          c.amount,
          c.method,
          c.status,
          c.note,
        ];
      }),
      [],
      ['--- บิลคงค้างปัจจุบัน ---'],
      ['เลขที่บิล', 'วันที่บิล', 'ลูกค้า', 'จำนวนรายการ', 'ยอดรวม', 'เก็บแล้ว', 'ค้าง', 'สถานะ', 'รายละเอียด'],
      ...collectableGroups.map((g) => {
        const meta = groupMetaMap.get(g.groupKey);
        return [
          g.billNo,
          g.date,
          meta?.customerLabel || '—',
          g.items.length,
          g.totalAmount,
          g.paidAmount,
          g.outstandingAmount,
          g.collectionStatus,
          meta?.productSummary || '',
        ];
      }),
    ];
    downloadCsvRows(rows, `collections-${reportMode}-${range.start}-to-${range.end}.csv`);
  };

  return (
    <div>
      <FlowBar active="collections" onNavigate={(p) => onNavigate(p)} />

      <div className="notice">
        เลือก <b>เลขที่บิล</b> แล้วบันทึกการเก็บเงิน · ยอดรวมด้านล่างประวัติจะเปลี่ยนตามตัวกรอง
      </div>

      <div className="cards">
        <div className="card">
          <div className="stat-label">เก็บแล้วสะสม</div>
          <div className="stat">{money(totalCollected)}</div>
        </div>
        <div className="card">
          <div className="stat-label">ค้างเก็บ</div>
          <div className="stat">{money(totalPendingCollect)}</div>
          <div className="stat-sub">{collectableGroups.length} กลุ่มบิล</div>
        </div>
        <div className="card">
          <div className="stat-label">ยอดตัดบิล</div>
          <div className="stat">{money(totalBillSales)}</div>
        </div>
        <div className="card">
          <div className="stat-label">รายการเก็บเงิน</div>
          <div className="stat">{data.collections.length}</div>
        </div>
      </div>

      <div className="grid2">
        <div className="panel">
          <h2>{editColId ? 'แก้ไข' : 'บันทึก'}เก็บเงิน</h2>
          <form
            className="form-grid"
            onSubmit={(e) => {
              e.preventDefault();
              void submitCollection(false);
            }}
          >
            {collectableGroups.length > 0 || selectedMeta ? (
              <div className="field">
                <label>ค้นหา / เลือกบิล</label>
                <input
                  placeholder="พิมพ์เลขที่บิล หรือชื่อลูกค้า"
                  value={billSearch}
                  onChange={(e) => setBillSearch(e.target.value)}
                />
                <div style={{ maxHeight: 260, overflow: 'auto', marginTop: 8 }}>
                  {pickerList.length === 0 ? (
                    <div className="muted">ไม่พบบิล</div>
                  ) : (
                    pickerList.map((g) => {
                      const meta = groupMetaMap.get(g.groupKey);
                      const pillCls =
                        g.collectionStatus === 'เก็บครบแล้ว'
                          ? ''
                          : g.collectionStatus === 'เก็บบางส่วน'
                            ? 'blue'
                            : 'warn';
                      return (
                        <div
                          key={g.groupKey}
                          className={`bill-pick ${g.groupKey === selectedGroupKey ? 'active' : ''}`}
                          onClick={() => handleSelectGroup(g.groupKey)}
                        >
                          <div className="row">
                            <div>
                              <b>{g.billNo}</b> · {niceDate(g.date)}
                              {g.items.length > 1 && (
                                <>
                                  {' '}
                                  · <span className="pill blue">{g.items.length} รายการ</span>
                                </>
                              )}
                              {meta?.hasLegacy && (
                                <>
                                  {' '}
                                  · <span className="pill warn">เก่า</span>
                                </>
                              )}
                              <div className="muted">{meta?.productSummary}</div>
                              <div className="muted">{meta?.customerLabel}</div>
                            </div>
                            <div className="right">
                              <b>{moneyShort(g.outstandingAmount)}</b>
                              <div className="muted">จาก {moneyShort(g.totalAmount)}</div>
                              <span className={`pill ${pillCls}`}>
                                {g.collectionStatus === 'เก็บครบแล้ว'
                                  ? 'เก็บครบ'
                                  : g.collectionStatus === 'ยังไม่เก็บ'
                                    ? 'ค้างเก็บ'
                                    : g.collectionStatus}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ) : (
              <div className="empty">ไม่มีบิลค้างเก็บ</div>
            )}

            <div>
              {!selectedMeta ? (
                <div className="notice warn">ยังไม่ได้เลือกบิล</div>
              ) : (
                <div className="notice">
                  <b>เลขที่บิล:</b> {selectedMeta.group.billNo} ·{' '}
                  {niceDate(selectedMeta.group.date)}
                  {selectedMeta.group.items.length > 1 && (
                    <>
                      {' '}
                      · <span className="pill blue">รวม {selectedMeta.group.items.length} รายการ</span>
                    </>
                  )}
                  {selectedMeta.hasLegacy && (
                    <>
                      {' '}
                      · <span className="pill warn">บิลค้างเก่า</span>
                    </>
                  )}
                  <br />
                  ลูกค้า: <b>{selectedMeta.customerLabel}</b>
                  <br />
                  ยอดรวม <b>{money(selectedMeta.group.totalAmount)}</b> · เก็บแล้ว{' '}
                  <b>{money(selectedMeta.group.paidAmount)}</b> · ค้าง{' '}
                  <b>{money(Math.max(0, selectedMeta.group.outstandingAmount))}</b>
                  {selectedMeta.group.items.length > 1 && (
                    <div className="bill-lines">
                      {selectedMeta.group.items.map((it) => (
                        <div key={it.id}>
                          <span>
                            {it.productId
                              ? productMap.get(it.productId)?.name || 'ไม่พบสินค้า'
                              : it.legacy
                                ? 'บิลเก่า'
                                : '—'}{' '}
                            · {fmtNum(it.weightKg)} กก.
                          </span>
                          <span>
                            ค้าง {moneyShort(Math.max(0, it.outstandingAmount))} /{' '}
                            {moneyShort(it.totalAmount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="field">
              <label>วันที่เก็บ *</label>
              <input
                type="date"
                value={colDate}
                onChange={(e) => setColDate(coerceDateInputValue(e.target.value))}
                required
              />
              <div className="muted" style={{ marginTop: 4 }}>
                ตรงกับวันที่ไทย: <b>{niceDate(normalizeDateISO(colDate))}</b> (พ.ศ.)
              </div>
            </div>

            <div className="field">
              <label>จำนวนเงินที่เก็บ (บาท) *</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={colAmount}
                onChange={(e) => setColAmount(e.target.value)}
                required
              />
              <div className="muted" style={{ marginTop: 4 }}>
                หลายรายการในกลุ่ม — กระจายยอดอัตโนมัติ (FIFO)
              </div>
            </div>

            <div className="field">
              <label>วิธีรับเงิน *</label>
              <select
                value={colMethod}
                onChange={(e) => setColMethod(e.target.value as CollectionMethod)}
                required
              >
                {PAY_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>สถานะ</label>
              <select
                value={colStatus}
                onChange={(e) => setColStatus(e.target.value as CollectionStatus)}
              >
                <option value="เก็บแล้ว">เก็บแล้ว</option>
                <option value="ค้างเก็บ">ค้างเก็บ (จดไว้ก่อน)</option>
              </select>
            </div>

            <div className="field">
              <label>หมายเหตุ</label>
              <textarea value={colNote} onChange={(e) => setColNote(e.target.value)} />
            </div>

            <div className="form-actions">
              <button type="submit" className="v4-btn" disabled={colBusy}>
                {colBusy ? 'กำลังบันทึก...' : 'บันทึกเก็บเงิน'}
              </button>
              {editColId && (
                <button
                  type="button"
                  className="v4-btn secondary"
                  onClick={resetColForm}
                  disabled={colBusy}
                >
                  ยกเลิก
                </button>
              )}
              <button
                type="button"
                className="v4-btn secondary"
                onClick={() => {
                  if (!selectedMeta) {
                    notify('warning', 'เลือกบิลก่อน');
                    return;
                  }
                  setColAmount(String(Math.max(0, selectedMeta.group.outstandingAmount)));
                }}
              >
                ใส่ยอดค้างทั้งหมด
              </button>
            </div>
          </form>
        </div>

        <div className="panel">
          <div className="section-head">
            <h2>ประวัติเก็บเงิน</h2>
            <div className="quick-actions">
              <span className="pill">{data.collections.length} รายการ</span>
              <button
                type="button"
                className="v4-btn secondary small"
                onClick={handleExportColsCsv}
              >
                ส่งออก CSV
              </button>
            </div>
          </div>

          <div className="toolbar">
            <input
              placeholder="ค้นหาเลขบิล / ลูกค้า"
              value={colFilterText}
              onChange={(e) => setColFilterText(e.target.value)}
            />
            <MultiSelect
              options={PAY_METHODS.map((m) => ({ value: m, label: m }))}
              selected={colMethodsFilter}
              onChange={setColMethodsFilter}
              allLabel="ทุกวิธี"
            />
            <MultiSelect
              options={[
                { value: 'เก็บแล้ว', label: 'เก็บแล้ว' },
                { value: 'ค้างเก็บ', label: 'ค้างเก็บ' },
              ]}
              selected={colStatusFilter}
              onChange={setColStatusFilter}
              allLabel="ทุกสถานะ"
            />
            <input
              type="date"
              value={colFilterDate}
              onChange={(e) => setColFilterDate(coerceDateInputValue(e.target.value))}
            />
          </div>

          {filteredCols.length === 0 ? (
            <div className="empty">ยังไม่มีรายการเก็บเงิน</div>
          ) : (
            <div className="table-wrap">
              <table className="v4-table">
                <thead>
                  <tr>
                    <th>วันที่เก็บ</th>
                    <th>เลขที่บิล</th>
                    <th>ลูกค้า</th>
                    <th className="right">จำนวน</th>
                    <th>วิธี</th>
                    <th>สถานะ</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCols.map((c) => {
                    const b = billMap.get(c.billId);
                    const pName = c.productId ? productMap.get(c.productId)?.name || '-' : '—';
                    return (
                      <tr key={c.id}>
                        <td>{niceDate(c.date)}</td>
                        <td>
                          <b>{c.billNo || b?.billNo || '-'}</b>
                          <div className="muted">
                            {pName} · {fmtNum(b?.weightKg || 0)} กก.
                          </div>
                          {c.note && <div className="muted">{c.note}</div>}
                        </td>
                        <td>
                          {customerMap.get(c.customerId || b?.customerId || '')?.name || '-'}
                        </td>
                        <td className="right">
                          <b>{money(c.amount)}</b>
                        </td>
                        <td>
                          <span className="pill blue">{c.method}</span>
                        </td>
                        <td>
                          <span className={`pill ${c.status === 'เก็บแล้ว' ? '' : 'warn'}`}>
                            {c.status}
                          </span>
                        </td>
                        <td>
                          <div className="quick-actions">
                            <button
                              type="button"
                              className="v4-btn secondary small"
                              onClick={() => startEditCol(c)}
                            >
                              แก้ไข
                            </button>
                            <button
                              type="button"
                              className="v4-btn danger small"
                              onClick={() => setDeleteColTarget(c)}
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

          <div className="filter-sum">
            <div className="fs-item">
              <div className="fs-label">จำนวนรายการ (ตามตัวกรอง)</div>
              <div className="fs-val">{filteredCols.length}</div>
            </div>
            <div className="fs-item">
              <div className="fs-label">รวมจำนวนเงิน</div>
              <div className="fs-val">{money(filtAll)}</div>
            </div>
            <div className="fs-item">
              <div className="fs-label">เฉพาะสถานะเก็บแล้ว</div>
              <div className="fs-val" style={{ color: 'var(--green)' }}>
                {money(filtDone)}
              </div>
            </div>
            <div className="fs-item">
              <div className="fs-label">สถานะค้างเก็บ (จดไว้)</div>
              <div className="fs-val" style={{ color: 'var(--amber)' }}>
                {money(filtPend)}
              </div>
            </div>
            {filtByMethod.length > 0 && (
              <div className="fs-item" style={{ flex: 1, minWidth: 180 }}>
                <div className="fs-label">แยกตามวิธีรับเงิน</div>
                <div className="fs-val" style={{ fontSize: 14, fontWeight: 650 }}>
                  {filtByMethod.map((x) => `${x.m} ${moneyShort(x.amount)}`).join(' · ')}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* คีย์บิลค้างเก่า */}
      <div className="grid2">
        <div className="panel">
          <h2>{legacyEditId ? 'แก้ไข' : 'คีย์'}บิลค้างเก่า</h2>
          <div className="notice warn">สำหรับบิลเก่าที่ยังค้างเก็บ ไม่อ้างอิงการขึ้นรถ</div>
          <form className="form-grid" onSubmit={handleSaveLegacyBill}>
            <div className="field">
              <label>วันที่บิล *</label>
              <input
                type="date"
                value={legacyDate}
                onChange={(e) => setLegacyDate(coerceDateInputValue(e.target.value))}
                required
              />
              <div className="muted" style={{ marginTop: 4 }}>
                ตรงกับวันที่ไทย: <b>{niceDate(normalizeDateISO(legacyDate))}</b> (พ.ศ.)
              </div>
            </div>
            <div className="field">
              <label>เลขที่บิล *</label>
              <input
                value={legacyBillNo}
                onChange={(e) => setLegacyBillNo(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>ลูกค้า</label>
              <select
                value={legacyCustomerId}
                onChange={(e) => setLegacyCustomerId(e.target.value)}
              >
                <option value="">ไม่ระบุ</option>
                {data.customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>สินค้า (ถ้ามี)</label>
              <select
                value={legacyProductId}
                onChange={(e) => setLegacyProductId(e.target.value)}
              >
                <option value="">ไม่ระบุ</option>
                {data.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>น้ำหนัก (กก.)</label>
              <input
                type="number"
                min="0"
                step="0.001"
                value={legacyKg}
                onChange={(e) => setLegacyKg(e.target.value)}
              />
            </div>
            <div className="field">
              <label>ยอดบิลค้าง (บาท) *</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={legacyTotal}
                onChange={(e) => setLegacyTotal(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>หมายเหตุ</label>
              <textarea
                value={legacyNote}
                onChange={(e) => setLegacyNote(e.target.value)}
              />
            </div>
            <div className="form-actions">
              <button type="submit" className="v4-btn" disabled={legacyBusy}>
                {legacyBusy
                  ? 'กำลังบันทึก...'
                  : legacyEditId
                    ? 'บันทึกแก้ไข'
                    : 'เพิ่มบิลค้างเก่า'}
              </button>
              {legacyEditId && (
                <button
                  type="button"
                  className="v4-btn secondary"
                  onClick={resetLegacyForm}
                  disabled={legacyBusy}
                >
                  ยกเลิก
                </button>
              )}
            </div>
          </form>
        </div>
        <div />
      </div>

      {/* รายงานเก็บเงิน */}
      <div className="panel">
        <div className="section-head">
          <h2>รายงานเก็บเงิน</h2>
          <div className="quick-actions no-print">
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={handleExportReportCsv}
            >
              ส่งออก CSV ช่วงนี้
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

        <div className="report-controls no-print">
          <label>
            รูปแบบ
            <select
              value={reportMode}
              onChange={(e) => setReportMode(e.target.value as ReportRangeMode)}
            >
              <option value="day">รายวัน</option>
              <option value="week">รายสัปดาห์</option>
              <option value="month">รายเดือน</option>
            </select>
          </label>
          <label>
            เลือกวันที่
            <input
              type="date"
              value={reportAnchor}
              onChange={(e) => e.target.value && setReportAnchor(coerceDateInputValue(e.target.value))}
            />
          </label>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={() => shiftReport(-1)}
          >
            ◀
          </button>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={() => setReportAnchor(getTodayISO())}
          >
            วันนี้
          </button>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={() => shiftReport(1)}
          >
            ▶
          </button>
        </div>

        <div className="report-title">
          <div className="range">
            {niceDate(range.start)}
            {range.start !== range.end ? ` ถึง ${niceDate(range.end)}` : ''}
          </div>
        </div>

        <div className="cards" style={{ marginTop: 8 }}>
          <div className="card">
            <div className="stat-label">เก็บได้ช่วงนี้</div>
            <div className="stat" style={{ fontSize: 22 }}>
              {money(rangeGot)}
            </div>
            <div className="stat-sub">{colsInRange.length} รายการ</div>
          </div>
          <div className="card">
            <div className="stat-label">ค้างเก็บทั้งหมด</div>
            <div className="stat" style={{ fontSize: 22, color: 'var(--amber)' }}>
              {money(totalPendingCollect)}
            </div>
          </div>
          <div className="card">
            <div className="stat-label">สด</div>
            <div className="stat" style={{ fontSize: 20 }}>
              {money(rangeCash)}
            </div>
          </div>
          <div className="card">
            <div className="stat-label">โอน / เช็ค</div>
            <div className="stat" style={{ fontSize: 20 }}>
              {money(rangeTransferCheck)}
            </div>
          </div>
        </div>

        {collectableGroups.length === 0 ? (
          <div className="empty">ไม่มีบิลค้างเก็บ 🎉</div>
        ) : (
          <>
            <div className="section-head" style={{ marginTop: 8 }}>
              <h2 style={{ fontSize: 16, margin: 0 }}>บิลคงค้าง</h2>
            </div>
            <div className="table-wrap">
              <table className="v4-table">
                <thead>
                  <tr>
                    <th>เลขที่บิล</th>
                    <th>วันที่บิล</th>
                    <th>ลูกค้า</th>
                    <th>รายการ</th>
                    <th className="right">ยอดรวม</th>
                    <th className="right">เก็บแล้ว</th>
                    <th className="right">ค้าง</th>
                    <th>สถานะ</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {collectableGroups.map((g) => {
                    const meta = groupMetaMap.get(g.groupKey);
                    const pillCls =
                      g.collectionStatus === 'เก็บบางส่วน' ? 'blue' : 'warn';
                    return (
                      <tr key={g.groupKey}>
                        <td>
                          <b>{g.billNo}</b>
                          {meta?.hasLegacy && <div className="muted">เก่า</div>}
                        </td>
                        <td>{niceDate(g.date)}</td>
                        <td>{meta?.customerLabel || '—'}</td>
                        <td className="muted">{meta?.productSummary}</td>
                        <td className="right">{moneyShort(g.totalAmount)}</td>
                        <td className="right">{moneyShort(g.paidAmount)}</td>
                        <td className="right">
                          <b>{moneyShort(g.outstandingAmount)}</b>
                        </td>
                        <td>
                          <span className={`pill ${pillCls}`}>
                            {g.collectionStatus === 'ยังไม่เก็บ'
                              ? 'ค้างเก็บ'
                              : g.collectionStatus}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="v4-btn small"
                            onClick={() => {
                              handleSelectGroup(g.groupKey);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                          >
                            เลือก
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={6}>รวมค้าง</td>
                    <td className="right">
                      <b>{moneyShort(totalPendingCollect)}</b>
                    </td>
                    <td colSpan={2}></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </div>

      <ConfirmModal
        open={overpayConfirmOpen}
        title="จำนวนเงินเกินยอดค้าง"
        message={`ยอดเก็บเงิน (${money(Number(colAmount))}) มากกว่ายอดค้างเก็บของบิลกลุ่มนี้\n\nต้องการบันทึกยอดเก็บเงินนี้ต่อหรือไม่?`}
        confirmLabel="ยืนยันบันทึก"
        variant="warning"
        busy={colBusy}
        onCancel={() => setOverpayConfirmOpen(false)}
        onConfirm={() => submitCollection(true)}
      />

      <ConfirmModal
        open={Boolean(deleteColTarget)}
        title="ยืนยันลบรายการเก็บเงิน"
        message={`ต้องการลบรายการเก็บเงินบิล ${deleteColTarget?.billNo || ''} (${deleteColTarget ? money(deleteColTarget.amount) : ''}) ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
        busy={colBusy}
        onCancel={() => setDeleteColTarget(null)}
        onConfirm={handleDeleteCollection}
      />
    </div>
  );
};

/* ===== Expenses View (ค่าใช้จ่ายอื่นๆ) ===== */
interface ExpensesViewProps {
  data: ShopData;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const ExpensesView: React.FC<ExpensesViewProps> = ({ data, onRefresh, notify }) => {
  const categories = data.settings.expenseCategories?.length
    ? data.settings.expenseCategories
    : ['ค่าขนส่ง', 'ค่าแรง', 'ค่าน้ำมัน', 'ค่าเช่า', 'ค่าน้ำ/ไฟ', 'วัสดุสิ้นเปลือง', 'ซ่อมบำรุง', 'อื่นๆ'];

  const [editId, setEditId] = useState<string | null>(null);
  const [date, setDate] = useState(getTodayISO());
  const [category, setCategory] = useState(categories[0] || 'อื่นๆ');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const [filterText, setFilterText] = useState('');
  const [filterCats, setFilterCats] = useState<string[]>([]);
  const [filterDate, setFilterDate] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Expense | null>(null);

  const resetForm = () => {
    setEditId(null);
    setDate(getTodayISO());
    setCategory(categories[0] || 'อื่นๆ');
    setAmount('');
    setNote('');
  };

  const startEdit = (r: Expense) => {
    setEditId(r.id);
    setDate(normalizeDateISO(r.date));
    setCategory(r.category);
    setAmount(String(r.amount));
    setNote(r.note || r.description || '');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('error', 'จำนวนเงินต้องมากกว่า 0');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        date: normalizeDateISO(date),
        category,
        amount: amt,
        description: note.trim() || category,
        note: note.trim(),
      };
      if (editId) {
        await api.updateExpense(editId, payload);
        notify('success', 'แก้ไขค่าใช้จ่ายเรียบร้อยแล้ว');
      } else {
        await api.createExpense(payload);
        notify('success', 'บันทึกค่าใช้จ่ายเรียบร้อยแล้ว');
      }
      resetForm();
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'บันทึกค่าใช้จ่ายไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.deleteExpense(deleteTarget.id);
      notify('success', 'ลบค่าใช้จ่ายเรียบร้อยแล้ว');
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const today = getTodayISO();
  const thisMonth = today.slice(0, 7);
  const sumAll = data.expenses.reduce((s, x) => s + Number(x.amount || 0), 0);
  const sumToday = data.expenses
    .filter((x) => x.date === today)
    .reduce((s, x) => s + Number(x.amount || 0), 0);
  const sumMonth = data.expenses
    .filter((x) => (x.date || '').startsWith(thisMonth))
    .reduce((s, x) => s + Number(x.amount || 0), 0);

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return [...data.expenses]
      .filter((r) => {
        if (filterDate && r.date !== filterDate) return false;
        if (filterCats.length > 0 && !filterCats.includes(r.category)) return false;
        if (q) {
          if (!`${r.category} ${r.note || ''} ${r.description || ''}`.toLowerCase().includes(q)) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [data.expenses, filterDate, filterCats, filterText]);

  const filteredSum = filtered.reduce((s, x) => s + Number(x.amount || 0), 0);

  const handleExportCsv = () => {
    const rows: (string | number)[][] = [
      ['วันที่', 'หมวด', 'จำนวนเงิน', 'หมายเหตุ'],
      ...data.expenses.map((r) => [r.date || '', r.category || '', r.amount, r.note || r.description || '']),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `expenses-${getTodayISO()}.csv`);
  };

  return (
    <div>
      <div className="notice">บันทึกค่าใช้จ่ายนอกเหนือต้นทุนซื้อสินค้า · ตัวกรอง multi-select</div>

      <div className="cards">
        <div className="card">
          <div className="stat-label">ค่าใช้จ่ายสะสม</div>
          <div className="stat">{money(sumAll)}</div>
        </div>
        <div className="card">
          <div className="stat-label">จำนวนรายการ</div>
          <div className="stat">{data.expenses.length}</div>
        </div>
        <div className="card">
          <div className="stat-label">วันนี้</div>
          <div className="stat">{money(sumToday)}</div>
        </div>
        <div className="card">
          <div className="stat-label">เดือนนี้</div>
          <div className="stat">{money(sumMonth)}</div>
        </div>
      </div>

      <div className="grid2">
        <div className="panel">
          <h2>{editId ? 'แก้ไข' : 'เพิ่ม'}ค่าใช้จ่าย</h2>
          <form className="form-grid" onSubmit={handleSave}>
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
              <label>หมวด *</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                required
              >
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>จำนวนเงิน (บาท) *</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>หมายเหตุ</label>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="form-actions">
              <button type="submit" className="v4-btn" disabled={busy}>
                {busy ? 'กำลังบันทึก...' : 'บันทึกค่าใช้จ่าย'}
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
            <h2>รายการค่าใช้จ่าย</h2>
            <div className="quick-actions">
              <span className="pill">
                {data.expenses.length} รายการ · รวม {money(sumAll)}
              </span>
              <button
                type="button"
                className="v4-btn secondary small"
                onClick={handleExportCsv}
              >
                ส่งออก CSV
              </button>
            </div>
          </div>

          <div className="toolbar">
            <input
              placeholder="ค้นหาหมวด / หมายเหตุ"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
            <MultiSelect
              options={categories.map((c) => ({ value: c, label: c }))}
              selected={filterCats}
              onChange={setFilterCats}
              allLabel="ทุกหมวด"
            />
            <input
              type="date"
              value={filterDate}
              onChange={(e) => setFilterDate(coerceDateInputValue(e.target.value))}
            />
          </div>

          {filtered.length === 0 ? (
            <div className="empty">ยังไม่มีค่าใช้จ่าย</div>
          ) : (
            <div className="table-wrap">
              <table className="v4-table">
                <thead>
                  <tr>
                    <th>วันที่</th>
                    <th>หมวด</th>
                    <th className="right">จำนวน</th>
                    <th>หมายเหตุ</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => (
                    <tr key={r.id}>
                      <td>{niceDate(r.date)}</td>
                      <td>
                        <span className="pill blue">{r.category}</span>
                      </td>
                      <td className="right">
                        <b>{money(r.amount)}</b>
                      </td>
                      <td>{r.note || r.description || ''}</td>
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
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>รวม</td>
                    <td className="right">
                      <b>{money(filteredSum)}</b>
                    </td>
                    <td colSpan={2}></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="ยืนยันลบค่าใช้จ่าย"
        message={`ต้องการลบรายการค่าใช้จ่ายหมวด ${deleteTarget?.category || ''} (${deleteTarget ? money(deleteTarget.amount) : ''}) ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
      />
    </div>
  );
};

/* ===== Claims View (เคลมของเสีย) ===== */
interface ClaimsViewProps {
  data: ShopData;
  onRefresh: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
}

export const ClaimsView: React.FC<ClaimsViewProps> = ({ data, onRefresh, notify }) => {
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const supplierMap = useMemo(() => new Map(data.suppliers.map((s) => [s.id, s])), [data.suppliers]);
  const reasons = data.settings.claimReasons?.length
    ? data.settings.claimReasons
    : ['เน่าเสีย', 'ช้ำ/เสียหาย', 'น้ำหนักขาด', 'คุณภาพไม่ตรง', 'อื่น ๆ'];

  const [editId, setEditId] = useState<string | null>(null);
  const [date, setDate] = useState(getTodayISO());
  const [productId, setProductId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [claimAmount, setClaimAmount] = useState('');
  const [reason, setReason] = useState(reasons[0] || 'เน่าเสีย');
  const [status, setStatus] = useState<ClaimStatus>('รอดำเนินการ');
  const [deductStock, setDeductStock] = useState<'yes' | 'no'>('yes');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Claim | null>(null);

  const resetForm = () => {
    setEditId(null);
    setDate(getTodayISO());
    setProductId('');
    setSupplierId('');
    setWeightKg('');
    setClaimAmount('');
    setReason(reasons[0] || 'เน่าเสีย');
    setStatus('รอดำเนินการ');
    setDeductStock('yes');
    setNote('');
  };

  const startEdit = (r: Claim) => {
    setEditId(r.id);
    setDate(normalizeDateISO(r.date));
    setProductId(r.productId);
    setSupplierId(r.supplierId || '');
    setWeightKg(String(r.weightKg));
    setClaimAmount(String(r.claimAmount));
    setReason(r.reason);
    setStatus(r.status);
    setDeductStock(r.deductStock ? 'yes' : 'no');
    setNote(r.note || '');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const kg = Number(weightKg);
    const val = Number(claimAmount);
    if (!productId) {
      notify('error', 'กรุณาเลือกสินค้า');
      return;
    }
    if (!Number.isFinite(kg) || kg < 0 || !Number.isFinite(val) || val < 0) {
      notify('error', 'น้ำหนักหรือมูลค่าเคลมไม่ถูกต้อง');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        date: normalizeDateISO(date),
        productId,
        supplierId,
        weightKg: kg,
        claimAmount: val,
        reason,
        status,
        deductStock: deductStock === 'yes',
        note: note.trim(),
      };
      if (editId) {
        await api.updateClaim(editId, payload);
        notify('success', 'แก้ไขรายการเคลมเรียบร้อยแล้ว');
      } else {
        await api.createClaim(payload);
        notify('success', 'บันทึกรายการเคลมเรียบร้อยแล้ว');
      }
      resetForm();
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'บันทึกเคลมไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.deleteClaim(deleteTarget.id);
      notify('success', 'ลบรายการเคลมเรียบร้อยแล้ว');
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ลบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const sortedClaims = useMemo(
    () => [...data.claims].sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [data.claims]
  );

  const handleExportCsv = () => {
    const rows: (string | number)[][] = [
      ['วันที่', 'สินค้า', 'Supplier', 'กก.', 'สาเหตุ', 'มูลค่า', 'สถานะ', 'ตัดสต็อก', 'หมายเหตุ'],
      ...data.claims.map((r) => [
        r.date || '',
        productMap.get(r.productId)?.name || 'ไม่พบสินค้า',
        supplierMap.get(r.supplierId)?.name || '-',
        r.weightKg,
        r.reason || '',
        r.claimAmount,
        r.status || '',
        r.deductStock ? 'ใช่' : 'ไม่',
        r.note || '',
      ]),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `claims-${getTodayISO()}.csv`);
  };

  return (
    <div className="grid2">
      <div className="panel">
        <h2>{editId ? 'แก้ไข' : 'บันทึก'}เคลมของเสีย</h2>
        <form className="form-grid" onSubmit={handleSave}>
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
            <label>Supplier</label>
            <select
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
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
            <label>น้ำหนักของเสีย (กก.) *</label>
            <input
              type="number"
              min="0"
              step="0.001"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label>มูลค่าเคลม (บาท) *</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={claimAmount}
              onChange={(e) => setClaimAmount(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label>สาเหตุ *</label>
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              {reasons.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>สถานะชดเชย</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as ClaimStatus)}
            >
              <option value="รอดำเนินการ">รอดำเนินการ</option>
              <option value="ชดเชยแล้ว">ชดเชยแล้ว</option>
              <option value="ไม่อนุมัติ">ไม่อนุมัติ</option>
            </select>
          </div>
          <div className="field">
            <label>ตัดออกจากสต็อก?</label>
            <select
              value={deductStock}
              onChange={(e) => setDeductStock(e.target.value as 'yes' | 'no')}
            >
              <option value="yes">ตัดสต็อก</option>
              <option value="no">ไม่ตัดสต็อก</option>
            </select>
          </div>
          <div className="field">
            <label>หมายเหตุ</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="form-actions">
            <button type="submit" className="v4-btn" disabled={busy}>
              {busy ? 'กำลังบันทึก...' : 'บันทึกเคลม'}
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
          <h2>รายการเคลม</h2>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={handleExportCsv}
          >
            ส่งออก CSV
          </button>
        </div>

        {sortedClaims.length === 0 ? (
          <div className="empty">ยังไม่มีรายการเคลม</div>
        ) : (
          <div className="table-wrap">
            <table className="v4-table">
              <thead>
                <tr>
                  <th>วันที่</th>
                  <th>สินค้า / Supplier</th>
                  <th>สาเหตุ</th>
                  <th className="right">กก.</th>
                  <th className="right">มูลค่า</th>
                  <th>สถานะ</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {sortedClaims.map((r) => (
                  <tr key={r.id}>
                    <td>{niceDate(r.date)}</td>
                    <td>
                      {productMap.get(r.productId)?.name || 'ไม่พบสินค้า'}
                      <div className="muted">
                        {supplierMap.get(r.supplierId)?.name || '-'}
                      </div>
                    </td>
                    <td>
                      {r.reason}
                      {r.note && <div className="muted">{r.note}</div>}
                    </td>
                    <td className="right">{fmtNum(r.weightKg)}</td>
                    <td className="right">{money(r.claimAmount)}</td>
                    <td>
                      <span className={`pill ${r.status === 'ชดเชยแล้ว' ? '' : 'warn'}`}>
                        {r.status}
                      </span>
                      {r.deductStock && <div className="muted">ตัดสต็อก</div>}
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="ยืนยันลบรายการเคลม"
        message={`ต้องการลบรายการเคลมวันที่ ${deleteTarget ? niceDate(deleteTarget.date) : ''} ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
      />
    </div>
  );
};
