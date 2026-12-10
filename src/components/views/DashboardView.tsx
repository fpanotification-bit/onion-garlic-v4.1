import React, { useMemo } from 'react';
import type { MenuId, ShopData } from '../../types/shop';
import {
  computeBillGroups,
  computeBillsWithCollections,
  computeLoadsWithStatus,
  computeStockSummaries,
  fmtNum,
  getTodayISO,
  money,
  moneyShort,
  niceDate,
} from '../../utils/calculations';
import { FlowBar } from '../ui/CommonUI';

interface DashboardViewProps {
  data: ShopData;
  onNavigate: (menu: MenuId, productId?: string) => void;
  onOpenBillModal: (loadId: string) => void;
  onGoCollectGroup: (billNo: string, billDate: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  data,
  onNavigate,
  onOpenBillModal,
  onGoCollectGroup,
}) => {
  const today = getTodayISO();
  const productMap = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const customerMap = useMemo(() => new Map(data.customers.map((c) => [c.id, c])), [data.customers]);

  const stocks = useMemo(
    () => computeStockSummaries(data.products, data.purchases, data.loads, data.claims),
    [data]
  );
  const loadsWithStatus = useMemo(
    () => computeLoadsWithStatus(data.loads, data.bills),
    [data.loads, data.bills]
  );
  const billsWithCol = useMemo(
    () => computeBillsWithCollections(data.bills, data.collections),
    [data.bills, data.collections]
  );
  const billGroups = useMemo(() => computeBillGroups(billsWithCol), [billsWithCol]);

  const pendingGroups = useMemo(
    () =>
      billGroups
        .filter((g) => g.totalAmount > 0 && g.collectionStatus !== 'เก็บครบแล้ว')
        .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.billNo.localeCompare(b.billNo, 'th')),
    [billGroups]
  );

  const openLoads = useMemo(
    () =>
      loadsWithStatus
        .filter((l) => l.remainingKg > 0.0005 || l.status === 'เกินจำนวน')
        .sort((a, b) => (a.date || '').localeCompare(b.date || '')),
    [loadsWithStatus]
  );

  const totalPurchase = data.purchases.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
  const totalBillSales = data.bills.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
  const billedTotalKg = data.bills.reduce((s, r) => s + Number(r.weightKg || 0), 0);
  const totalExpenses = data.expenses.reduce((s, r) => s + Number(r.amount || 0), 0);
  const collectedTotal = data.collections
    .filter((c) => c.status === 'เก็บแล้ว')
    .reduce((s, c) => s + Number(c.amount || 0), 0);
  const pendingCollectTotal = pendingGroups.reduce(
    (s, g) => s + Math.max(0, g.outstandingAmount),
    0
  );
  const expToday = data.expenses
    .filter((x) => x.date === today)
    .reduce((s, r) => s + Number(r.amount || 0), 0);
  const loadTodayKg = data.loads
    .filter((x) => x.date === today)
    .reduce((s, r) => s + Number(r.totalKg || 0), 0);

  return (
    <div>
      <div className="notice">
        ลำดับงาน: <b>ซื้อเข้า</b> → ดูสต็อก → <b>ขึ้นรถ</b> → ตัดบิลกลับ → <b>เก็บเงิน</b> · เลขบิลเดียวกันวันเดียวกัน <b>รวมยอดตั้งเก็บ</b>
      </div>

      <FlowBar active="dashboard" onNavigate={(p) => onNavigate(p)} />

      <div className="cards">
        <div className="card">
          <div className="stat-label">ยอดซื้อสะสม</div>
          <div className="stat">{money(totalPurchase)}</div>
          <div className="stat-sub">{data.purchases.length} รายการ</div>
        </div>
        <div className="card">
          <div className="stat-label">ยอดตัดบิล</div>
          <div className="stat">{money(totalBillSales)}</div>
          <div className="stat-sub">
            {data.bills.length} บิล · {fmtNum(billedTotalKg)} กก.
          </div>
        </div>
        <div className="card">
          <div className="stat-label">ค้างเก็บเงิน</div>
          <div className="stat">{money(pendingCollectTotal)}</div>
          <div className="stat-sub">
            {pendingGroups.length} กลุ่มบิล · เก็บแล้ว {money(collectedTotal)}
          </div>
        </div>
        <div className="card">
          <div className="stat-label">ค่าใช้จ่ายอื่นๆ</div>
          <div className="stat">{money(totalExpenses)}</div>
          <div className="stat-sub">
            วันนี้ {money(expToday)} · ขึ้นรถวันนี้ {fmtNum(loadTodayKg)} กก.
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="section-head">
          <h2>
            บิลค้างเก็บเงิน{' '}
            <span className="muted" style={{ fontSize: 13, fontWeight: 500 }}>
              (รวมเลขบิล+วันเดียวกัน)
            </span>
          </h2>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={() => onNavigate('collections')}
          >
            ไปหน้าเก็บเงิน
          </button>
        </div>
        {pendingGroups.length === 0 ? (
          <div className="empty">ไม่มีบิลค้างเก็บ</div>
        ) : (
          <div className="table-wrap">
            <table className="v4-table">
              <thead>
                <tr>
                  <th>เลขที่บิล</th>
                  <th>วันที่</th>
                  <th>ลูกค้า</th>
                  <th>รายการ</th>
                  <th className="right">ยอดรวม</th>
                  <th className="right">เก็บแล้ว</th>
                  <th className="right">ค้าง</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {pendingGroups.slice(0, 8).map((g) => {
                  const custNames = Array.from(
                    new Set(
                      g.items
                        .map((it) => customerMap.get(it.customerId)?.name)
                        .filter(Boolean)
                    )
                  );
                  const customerLabel = custNames.length > 0 ? custNames.join(', ') : '—';
                  const prodSummary = g.items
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

                  return (
                    <tr key={g.groupKey}>
                      <td>
                        <b>{g.billNo}</b>
                        {hasLegacy && <div className="muted">บิลค้างเก่า</div>}
                        {g.items.length > 1 && (
                          <div className="muted">{g.items.length} รายการรวม</div>
                        )}
                      </td>
                      <td>{niceDate(g.date)}</td>
                      <td>{customerLabel}</td>
                      <td className="muted">{prodSummary}</td>
                      <td className="right">{moneyShort(g.totalAmount)}</td>
                      <td className="right">{moneyShort(g.paidAmount)}</td>
                      <td className="right">
                        <b>{moneyShort(g.outstandingAmount)}</b>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="v4-btn small"
                          onClick={() => onGoCollectGroup(g.billNo, g.date)}
                        >
                          เก็บเงิน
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
          <h2>รายการขึ้นรถ-ส่งลูกค้า ที่ยังตัดบิลไม่ครบ</h2>
          <div className="quick-actions">
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => onNavigate('billTx')}
            >
              ดูรายการตัดบิล
            </button>
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => onNavigate('billing')}
            >
              ไปหน้าตัดบิล
            </button>
          </div>
        </div>
        {openLoads.length === 0 ? (
          <div className="empty">ไม่มีรายการรอตัดบิล</div>
        ) : (
          <div className="table-wrap">
            <table className="v4-table">
              <thead>
                <tr>
                  <th>วันที่ขึ้นรถ</th>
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
                {openLoads.slice(0, 10).map((l) => {
                  const pillCls =
                    l.status === 'รอตัดบิล'
                      ? 'warn'
                      : l.status === 'ตัดบิลบางส่วน'
                        ? 'blue'
                        : l.status === 'เกินจำนวน'
                          ? 'bad'
                          : '';
                  return (
                    <tr key={l.id}>
                      <td>{niceDate(l.date)}</td>
                      <td>
                        <span className={`pill ${l.loadType === 'ส่งลูกค้า' ? 'blue' : ''}`}>
                          {l.loadType === 'ส่งลูกค้า' ? 'ขึ้นรถ-ส่งลูกค้า' : l.loadType || 'ขึ้นรถ-ส่งลูกค้า'}
                        </span>
                      </td>
                      <td>
                        {productMap.get(l.productId)?.name || 'ไม่พบสินค้า'}
                        {l.customerId && (
                          <div className="muted">{customerMap.get(l.customerId)?.name || '-'}</div>
                        )}
                      </td>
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
          <h2>สต็อกคงเหลือ</h2>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={() => onNavigate('stock')}
          >
            ไปแท็บสต็อก
          </button>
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
        <div className="muted" style={{ marginTop: 8 }}>
          * กก./หน่วยจากตั้งค่า · สต็อก = ซื้อ − ขึ้นรถ − เคลมที่ตัด
        </div>
      </div>
    </div>
  );
};
