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

  const totalStockKg = stocks.reduce((s, x) => s + Math.max(0, x.remainingKg), 0);
  const totalPurchaseKg = data.purchases.reduce((s, r) => s + Number(r.totalKg || 0), 0);
  const inStockCount = stocks.filter((s) => s.remainingKg > 0).length;
  const collectionPct =
    totalBillSales > 0 ? Math.min(100, Math.round((collectedTotal / totalBillSales) * 100)) : 0;
  const stockPct =
    totalPurchaseKg > 0 ? Math.min(100, Math.round((totalStockKg / totalPurchaseKg) * 100)) : 0;
  const pendingPct =
    totalBillSales > 0
      ? Math.min(100, Math.round((pendingCollectTotal / totalBillSales) * 100))
      : 0;
  const expTodayPct =
    totalExpenses > 0 ? Math.min(100, Math.round((expToday / totalExpenses) * 100)) : 0;

  return (
    <div>
      <FlowBar active="dashboard" onNavigate={(p) => onNavigate(p)} />

      <div className="dash-layout">
        <div>
          <div className="dash-hero-banner">
            <div>
              <h2>ภาพรวมวันนี้ · {niceDate(today)}</h2>
              <p>
                ขึ้นรถวันนี้ <b className="tabular-nums">{fmtNum(loadTodayKg)}</b> กก. ·
                ค่าใช้จ่ายวันนี้ <b className="tabular-nums">{money(expToday)}</b> ·
                บิลรอเก็บเงิน <b className="tabular-nums">{pendingGroups.length}</b> กลุ่ม
              </p>
              <div className="dash-hero-cta">
                <button
                  type="button"
                  className="dash-hero-btn"
                  onClick={() => onNavigate('purchases')}
                >
                  + บันทึกซื้อเข้า
                </button>
                <button
                  type="button"
                  className="dash-hero-btn ghost"
                  onClick={() => onNavigate('billing')}
                >
                  ไปหน้าตัดบิลกลับ ({openLoads.length})
                </button>
              </div>
            </div>
            <svg
              width="124"
              height="88"
              viewBox="0 0 124 88"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="shrink-0 hidden sm:block"
              aria-hidden="true"
            >
              <rect x="6" y="14" width="38" height="32" rx="8" fill="#4B4256" />
              <path
                d="M19 14C19 9.5 22 6 25 6C28 6 31 9.5 31 14"
                stroke="#FBC756"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
              <circle cx="25" cy="30" r="6" fill="#FBC756" />
              <rect x="52" y="6" width="32" height="24" rx="7" fill="#FBC756" />
              <path d="M58 18H78" stroke="#4B4256" strokeWidth="2.5" strokeLinecap="round" />
              <path
                d="M42 38H106L98 66H50L42 38Z"
                fill="#FFFFFF"
                fillOpacity="0.96"
              />
              <path
                d="M32 30H40L44 38M48 48H96M52 57H92"
                stroke="#EA6D6A"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
              <circle cx="56" cy="76" r="5.5" fill="#4B4256" />
              <circle cx="90" cy="76" r="5.5" fill="#4B4256" />
              <circle cx="56" cy="76" r="2.2" fill="#FFFFFF" />
              <circle cx="90" cy="76" r="2.2" fill="#FFFFFF" />
            </svg>
          </div>

          <div className="cards-3">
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
              <div className="stat-sub">เก็บแล้ว {money(collectedTotal)}</div>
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

          <div className="panel" style={{ marginBottom: 0 }}>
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
        </div>

        <aside className="dash-amber-rail" aria-label="สรุปผลงานร้าน">
          <div className="dash-amber-head">
            <h2>สรุปผลงานร้าน</h2>
            <button
              type="button"
              className="dash-amber-link"
              onClick={() => onNavigate('sales')}
            >
              ดูรายงานขาย →
            </button>
          </div>

          <div className="amber-progress-list">
            <div className="amber-card">
              <div className="amber-card-top">
                <span className="amber-card-title">เก็บเงินได้แล้ว</span>
                <span className="amber-card-val">{moneyShort(collectedTotal)}</span>
              </div>
              <div className="amber-card-bar">
                <span style={{ width: `${Math.max(4, collectionPct)}%` }} />
              </div>
              <div className="amber-card-foot">
                <span>จากยอดบิล {moneyShort(totalBillSales)}</span>
                <span className="trend-chip mint">เก็บแล้ว {collectionPct}%</span>
              </div>
            </div>

            <div className="amber-card">
              <div className="amber-card-top">
                <span className="amber-card-title">ค้างเก็บเงินทั้งหมด</span>
                <span className="amber-card-val">{moneyShort(pendingCollectTotal)}</span>
              </div>
              <div className="amber-card-bar">
                <span style={{ width: `${Math.max(4, pendingPct)}%`, background: '#EF7976' }} />
              </div>
              <div className="amber-card-foot">
                <span>ค้างเก็บ {pendingGroups.length} กลุ่มบิล</span>
                <span className="trend-chip blush">{pendingGroups.length} บิล</span>
              </div>
            </div>

            <div className="amber-card">
              <div className="amber-card-top">
                <span className="amber-card-title">สต็อกคงเหลือรวม</span>
                <span className="amber-card-val">{fmtNum(totalStockKg)} กก.</span>
              </div>
              <div className="amber-card-bar">
                <span style={{ width: `${Math.max(4, stockPct)}%`, background: '#4B4256' }} />
              </div>
              <div className="amber-card-foot">
                <span>{inStockCount} รายการมีสินค้า</span>
                <span className="trend-chip butter">รอตัดบิล {openLoads.length}</span>
              </div>
            </div>

            <div className="amber-card">
              <div className="amber-card-top">
                <span className="amber-card-title">ค่าใช้จ่ายอื่นๆ</span>
                <span className="amber-card-val">{moneyShort(totalExpenses)}</span>
              </div>
              <div className="amber-card-bar">
                <span style={{ width: `${Math.max(4, expTodayPct)}%` }} />
              </div>
              <div className="amber-card-foot">
                <span>วันนี้ {moneyShort(expToday)}</span>
                <span className="trend-chip mint">{data.expenses.length} รายการ</span>
              </div>
            </div>
          </div>
        </aside>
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
