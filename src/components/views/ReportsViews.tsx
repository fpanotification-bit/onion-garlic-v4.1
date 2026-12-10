import React, { useMemo, useState } from 'react';
import type { ShopData } from '../../types/shop';
import {
  DAY_TH,
  buildNotebookLedger,
  buildSalesReportRows,
  coerceDateInputValue,
  downloadCsvRows,
  fmtNum,
  getReportRange,
  getTodayISO,
  money,
  moneyShort,
  niceDate,
  parseYMD,
  round2,
  toYMD,
  type ReportRangeMode,
} from '../../utils/calculations';

/* ===== StockReportView (รายงานสต็อกแบบสมุด) ===== */
export const StockReportView: React.FC<{ data: ShopData }> = ({ data }) => {
  const [mode, setMode] = useState<ReportRangeMode>('week');
  const [anchor, setAnchor] = useState(getTodayISO());

  const range = useMemo(() => getReportRange(mode, anchor), [mode, anchor]);
  const { start, end, days, titleSuffix } = range;

  const sumBuy = useMemo(
    () =>
      data.purchases
        .filter((r) => r.date >= start && r.date <= end)
        .reduce((s, r) => s + Number(r.totalAmount || 0), 0),
    [data.purchases, start, end]
  );

  const sumSale = useMemo(
    () =>
      data.bills
        .filter((b) => b.date >= start && b.date <= end && !b.legacy)
        .reduce((s, r) => s + Number(r.totalAmount || 0), 0),
    [data.bills, start, end]
  );

  const claimsInRange = useMemo(
    () => data.claims.filter((r) => r.date >= start && r.date <= end),
    [data.claims, start, end]
  );
  const sumClaim = claimsInRange.reduce((s, r) => s + Number(r.claimAmount || 0), 0);
  const sumComp = claimsInRange
    .filter((c) => c.status === 'ชดเชยแล้ว')
    .reduce((s, r) => s + Number(r.claimAmount || 0), 0);

  const sumExp = useMemo(
    () =>
      data.expenses
        .filter((r) => r.date >= start && r.date <= end)
        .reduce((s, r) => s + Number(r.amount || 0), 0),
    [data.expenses, start, end]
  );

  const ledger = useMemo(
    () => buildNotebookLedger(data.products, data.purchases, data.loads, data.claims, range),
    [data.products, data.purchases, data.loads, data.claims, range]
  );

  const totalsRow = useMemo(
    () => ({
      open: ledger.reduce((s, r) => s + r.open, 0),
      buy: ledger.reduce((s, r) => s + r.buy, 0),
      total: ledger.reduce((s, r) => s + r.total, 0),
      dayKg: days.map((_, i) => ledger.reduce((s, r) => s + r.dayKg[i], 0)),
      waste: ledger.reduce((s, r) => s + r.waste, 0),
      remain: ledger.reduce((s, r) => s + r.remain, 0),
    }),
    [ledger, days]
  );

  const shift = (dir: number) => {
    const d = parseYMD(anchor || getTodayISO());
    if (mode === 'day') d.setDate(d.getDate() + dir);
    else if (mode === 'week') d.setDate(d.getDate() + 7 * dir);
    else d.setMonth(d.getMonth() + dir);
    setAnchor(toYMD(d));
  };

  const jumpLabel =
    mode === 'day' ? 'วันนี้' : mode === 'week' ? 'วันนี้ / สัปดาห์นี้' : 'เดือนนี้';

  const latestDataDate = useMemo(() => {
    const dates = [
      ...data.purchases.map((r) => r.date),
      ...data.loads.map((r) => r.date),
      ...data.bills.map((r) => r.date),
      ...data.claims.map((r) => r.date),
      ...data.expenses.map((r) => r.date),
    ].filter((d) => Boolean(d) && /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (dates.length === 0) return '';
    return dates.sort().pop() || '';
  }, [data.purchases, data.loads, data.bills, data.claims, data.expenses]);

  const hasRangeActivity = useMemo(
    () =>
      data.purchases.some((r) => r.date >= start && r.date <= end) ||
      data.loads.some((r) => r.date >= start && r.date <= end) ||
      data.bills.some((r) => r.date >= start && r.date <= end) ||
      data.claims.some((r) => r.date >= start && r.date <= end) ||
      data.expenses.some((r) => r.date >= start && r.date <= end),
    [data.purchases, data.loads, data.bills, data.claims, data.expenses, start, end]
  );

  const handleExportCsv = () => {
    const rows: (string | number)[][] = [
      ['สินค้า', 'ยกยอด', 'ซื้อเพิ่ม', 'รวม', ...days, 'ของเสีย', 'เหลือ', 'ขายออกทั้งช่วง'],
      ...ledger.map((r) => [
        r.product.name,
        r.open,
        r.buy,
        r.total,
        ...r.dayKg,
        r.waste,
        r.remain,
        r.sold,
      ]),
    ];
    downloadCsvRows(rows, `ledger-${mode}-${start}-to-${end}.csv`);
  };

  return (
    <div>
      <div className="panel no-print">
        <div className="section-head">
          <h2>รายงานสต็อกแบบสมุด</h2>
          <div className="quick-actions">
            <button type="button" className="v4-btn secondary" onClick={handleExportCsv}>
              ส่งออก CSV
            </button>
            <button type="button" className="v4-btn secondary" onClick={() => window.print()}>
              พิมพ์
            </button>
          </div>
        </div>
        <div className="report-controls">
          <label>
            รูปแบบ
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as ReportRangeMode)}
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
              value={anchor}
              onChange={(e) => e.target.value && setAnchor(coerceDateInputValue(e.target.value))}
            />
          </label>
          <button type="button" className="v4-btn secondary small" onClick={() => shift(-1)}>
            ◀
          </button>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={() => setAnchor(getTodayISO())}
          >
            {jumpLabel}
          </button>
          <button type="button" className="v4-btn secondary small" onClick={() => shift(1)}>
            ▶
          </button>
          {!hasRangeActivity && latestDataDate && (latestDataDate < start || latestDataDate > end) && (
            <button
              type="button"
              className="v4-btn small"
              onClick={() => setAnchor(latestDataDate)}
            >
              ไปวันที่ล่าสุดที่มีข้อมูล ({niceDate(latestDataDate)})
            </button>
          )}
        </div>
        {!hasRangeActivity && latestDataDate && (latestDataDate < start || latestDataDate > end) && (
          <div className="notice warn" style={{ marginTop: 10 }}>
            ไม่มีรายการเคลื่อนไหวในช่วงวันที่เลือก (ข้อมูลล่าสุดอยู่ในวันที่ <b>{niceDate(latestDataDate)}</b>)
          </div>
        )}
      </div>

      <div className="cards">
        <div className="card">
          <div className="stat-label">ยอดซื้อช่วงนี้</div>
          <div className="stat">{money(sumBuy)}</div>
        </div>
        <div className="card">
          <div className="stat-label">ยอดขายช่วงนี้</div>
          <div className="stat">{money(sumSale)}</div>
        </div>
        <div className="card">
          <div className="stat-label">ค่าใช้จ่ายอื่นๆ</div>
          <div className="stat">{money(sumExp)}</div>
        </div>
        <div className="card">
          <div className="stat-label">เคลม / ชดเชย</div>
          <div className="stat">{money(sumClaim)}</div>
          <div className="stat-sub">ชดเชยแล้ว {money(sumComp)}</div>
        </div>
      </div>

      <div className="panel">
        <div className="report-title">
          <h2>รายงานสต็อก{titleSuffix}</h2>
          <div className="range">
            {niceDate(start)}
            {start !== end ? ` ถึง ${niceDate(end)}` : ''}
          </div>
          <div className="unit-note">หน่วย: กก. · ช่องวัน = ขายออก (จากขึ้นรถ)</div>
        </div>

        <div className="table-wrap">
          <table
            className="v4-table ledger"
            style={{ minWidth: Math.max(900, 420 + days.length * 70) }}
          >
            <thead>
              <tr>
                <th>สินค้า</th>
                <th className="num open">ยกยอด</th>
                <th className="num">ซื้อเพิ่ม</th>
                <th className="num">รวม</th>
                {days.map((d) => {
                  const dt = parseYMD(d);
                  if (mode === 'month') {
                    return (
                      <th key={d} className="daycol">
                        {dt.getDate()}
                        <div className="muted" style={{ fontWeight: 500, fontSize: 10 }}>
                          {DAY_TH[dt.getDay()]}
                        </div>
                      </th>
                    );
                  }
                  return (
                    <th key={d} className="daycol">
                      {DAY_TH[dt.getDay()]} {String(dt.getDate()).padStart(2, '0')}/
                      {String(dt.getMonth() + 1).padStart(2, '0')}
                    </th>
                  );
                })}
                <th className="num waste">ของเสีย</th>
                <th className="num remain">เหลือ</th>
              </tr>
            </thead>
            <tbody>
              {ledger.length === 0 ? (
                <tr>
                  <td colSpan={6 + days.length} className="empty">
                    ยังไม่มีสินค้า
                  </td>
                </tr>
              ) : (
                ledger.map((r) => (
                  <tr key={r.product.id}>
                    <td>
                      <b>{r.product.name}</b>
                    </td>
                    <td className="num open">{fmtNum(r.open)}</td>
                    <td className="num">{fmtNum(r.buy)}</td>
                    <td className="num">
                      <b>{fmtNum(r.total)}</b>
                    </td>
                    {r.dayKg.map((v, i) => (
                      <td key={days[i]} className="daycol num">
                        {v ? fmtNum(v) : '0'}
                      </td>
                    ))}
                    <td className="num waste">{fmtNum(r.waste)}</td>
                    <td className="num remain">{fmtNum(r.remain)}</td>
                  </tr>
                ))
              )}
            </tbody>
            <tfoot>
              <tr>
                <td>รวมทั้งหมด</td>
                <td className="num open">{fmtNum(totalsRow.open)}</td>
                <td className="num">{fmtNum(totalsRow.buy)}</td>
                <td className="num">{fmtNum(totalsRow.total)}</td>
                {totalsRow.dayKg.map((v, i) => (
                  <td key={days[i]} className="daycol num">
                    {fmtNum(v)}
                  </td>
                ))}
                <td className="num waste">{fmtNum(totalsRow.waste)}</td>
                <td className="num remain">{fmtNum(totalsRow.remain)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
};

/* ===== SalesProfitReportView (รายงานขาย / ต้นทุน / กำไร) ===== */
export const SalesProfitReportView: React.FC<{ data: ShopData }> = ({ data }) => {
  const [mode, setMode] = useState<ReportRangeMode>('week');
  const [anchor, setAnchor] = useState(getTodayISO());

  const range = useMemo(() => getReportRange(mode, anchor), [mode, anchor]);
  const { start, end, titleSuffix } = range;

  const rows = useMemo(
    () => buildSalesReportRows(data.products, data.purchases, data.bills, range),
    [data.products, data.purchases, data.bills, range]
  );

  const sumExp = useMemo(
    () =>
      data.expenses
        .filter((r) => r.date >= start && r.date <= end)
        .reduce((s, r) => s + Number(r.amount || 0), 0),
    [data.expenses, start, end]
  );

  const sum = useMemo(
    () =>
      rows.reduce(
        (a, r) => ({
          soldKg: a.soldKg + r.soldKg,
          salesBaht: a.salesBaht + r.salesBaht,
          costBaht: a.costBaht + r.costBaht,
          profitBaht: a.profitBaht + r.profitBaht,
          billCount: a.billCount + r.billCount,
        }),
        { soldKg: 0, salesBaht: 0, costBaht: 0, profitBaht: 0, billCount: 0 }
      ),
    [rows]
  );

  const netProfit = sum.profitBaht - sumExp;

  const shift = (dir: number) => {
    const d = parseYMD(anchor || getTodayISO());
    if (mode === 'day') d.setDate(d.getDate() + dir);
    else if (mode === 'week') d.setDate(d.getDate() + 7 * dir);
    else d.setMonth(d.getMonth() + dir);
    setAnchor(toYMD(d));
  };

  const jumpLabel =
    mode === 'day' ? 'วันนี้' : mode === 'week' ? 'วันนี้ / สัปดาห์นี้' : 'เดือนนี้';

  const latestDataDate = useMemo(() => {
    const dates = [
      ...data.bills.map((r) => r.date),
      ...data.purchases.map((r) => r.date),
      ...data.expenses.map((r) => r.date),
    ].filter((d) => Boolean(d) && /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (dates.length === 0) return '';
    return dates.sort().pop() || '';
  }, [data.bills, data.purchases, data.expenses]);

  const hasRangeActivity = useMemo(
    () =>
      data.bills.some((b) => b.date >= start && b.date <= end && !b.legacy) ||
      data.expenses.some((r) => r.date >= start && r.date <= end),
    [data.bills, data.expenses, start, end]
  );

  const handleExportCsv = () => {
    const out: (string | number)[][] = [
      ['สินค้า', 'ขาย (กก.)', 'ราคาขายเฉลี่ย/กก.', 'ขายทั้งสิ้น', 'ต้นทุน/กก.', 'ต้นทุนขาย', 'กำไร', 'มาร์จิน %', 'จำนวนบิล'],
      ...rows.map((r) => [
        r.product.name,
        r.soldKg,
        round2(r.avgSale),
        round2(r.salesBaht),
        round2(r.costPerKg),
        round2(r.costBaht),
        round2(r.profitBaht),
        r.salesBaht > 0 ? ((r.profitBaht / r.salesBaht) * 100).toFixed(2) : '',
        r.billCount,
      ]),
      [
        'รวมทั้งหมด',
        sum.soldKg,
        sum.soldKg > 0 ? round2(sum.salesBaht / sum.soldKg) : 0,
        round2(sum.salesBaht),
        '',
        round2(sum.costBaht),
        round2(sum.profitBaht),
        sum.salesBaht > 0 ? ((sum.profitBaht / sum.salesBaht) * 100).toFixed(2) : '',
        sum.billCount,
      ],
      [],
      ['ค่าใช้จ่ายอื่นๆ', '', '', '', '', '', round2(sumExp)],
      ['กำไรสุทธิ', '', '', '', '', '', round2(netProfit)],
    ];
    downloadCsvRows(out, `sales-${mode}-${start}-to-${end}.csv`);
  };

  const profitCls = (n: number) => (n >= 0 ? 'profit-pos' : 'profit-neg');

  return (
    <div>
      <div className="panel no-print">
        <div className="section-head">
          <h2>รายงานขาย / ต้นทุน / กำไร</h2>
          <div className="quick-actions">
            <button type="button" className="v4-btn secondary" onClick={handleExportCsv}>
              ส่งออก CSV
            </button>
            <button type="button" className="v4-btn secondary" onClick={() => window.print()}>
              พิมพ์
            </button>
          </div>
        </div>
        <div className="report-controls">
          <label>
            รูปแบบ
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as ReportRangeMode)}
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
              value={anchor}
              onChange={(e) => e.target.value && setAnchor(coerceDateInputValue(e.target.value))}
            />
          </label>
          <button type="button" className="v4-btn secondary small" onClick={() => shift(-1)}>
            ◀
          </button>
          <button
            type="button"
            className="v4-btn secondary small"
            onClick={() => setAnchor(getTodayISO())}
          >
            {jumpLabel}
          </button>
          <button type="button" className="v4-btn secondary small" onClick={() => shift(1)}>
            ▶
          </button>
          {!hasRangeActivity && latestDataDate && (latestDataDate < start || latestDataDate > end) && (
            <button
              type="button"
              className="v4-btn small"
              onClick={() => setAnchor(latestDataDate)}
            >
              ไปวันที่ล่าสุดที่มีข้อมูล ({niceDate(latestDataDate)})
            </button>
          )}
        </div>
        {!hasRangeActivity && latestDataDate && (latestDataDate < start || latestDataDate > end) && (
          <div className="notice warn" style={{ marginTop: 10 }}>
            ไม่พบรายการขายในช่วงวันที่เลือก (ข้อมูลล่าสุดอยู่ในวันที่ <b>{niceDate(latestDataDate)}</b>)
          </div>
        )}
      </div>

      <div className="cards">
        <div className="card">
          <div className="stat-label">ขายทั้งสิ้น</div>
          <div className="stat">{money(sum.salesBaht)}</div>
          <div className="stat-sub">
            {fmtNum(sum.soldKg)} กก. · {sum.billCount} บิล
          </div>
        </div>
        <div className="card">
          <div className="stat-label">ต้นทุนขาย</div>
          <div className="stat">{money(sum.costBaht)}</div>
        </div>
        <div className="card">
          <div className="stat-label">กำไรขั้นต้น</div>
          <div className={`stat ${profitCls(sum.profitBaht)}`}>{money(sum.profitBaht)}</div>
        </div>
        <div className="card">
          <div className="stat-label">กำไรสุทธิ</div>
          <div className={`stat ${profitCls(netProfit)}`}>{money(netProfit)}</div>
          <div className="stat-sub">ค่าใช้จ่าย {money(sumExp)}</div>
        </div>
      </div>

      <div className="panel">
        <div className="report-title">
          <h2>รายงานขาย{titleSuffix}</h2>
          <div className="range">
            {niceDate(start)}
            {start !== end ? ` ถึง ${niceDate(end)}` : ''}
          </div>
        </div>

        <div className="table-wrap">
          <table className="v4-table sales-table" style={{ minWidth: 900 }}>
            <thead>
              <tr>
                <th>สินค้า</th>
                <th className="num">ขาย (กก.)</th>
                <th className="num">ราคาขายเฉลี่ย/กก.</th>
                <th className="num">ขายทั้งสิ้น</th>
                <th className="num cost">ต้นทุน/กก.</th>
                <th className="num cost">ต้นทุนขาย</th>
                <th className="num profit">กำไร</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="empty">
                    ยังไม่มีสินค้า
                  </td>
                </tr>
              ) : (
                rows.map((r) => {
                  const has = r.soldKg > 0 || r.salesBaht > 0;
                  return (
                    <tr key={r.product.id} style={has ? undefined : { opacity: 0.55 }}>
                      <td>
                        <b>{r.product.name}</b>
                        <div className="muted">{r.billCount} บิล</div>
                      </td>
                      <td className="num">{fmtNum(r.soldKg)}</td>
                      <td className="num">{moneyShort(r.avgSale)}</td>
                      <td className="num">
                        <b>{moneyShort(r.salesBaht)}</b>
                      </td>
                      <td className="num cost">{moneyShort(r.costPerKg)}</td>
                      <td className="num cost">
                        <b>{moneyShort(r.costBaht)}</b>
                      </td>
                      <td className={`num profit ${profitCls(r.profitBaht)}`}>
                        <b>{moneyShort(r.profitBaht)}</b>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {r.salesBaht > 0
                            ? `${((r.profitBaht / r.salesBaht) * 100).toFixed(1)}%`
                            : '—'}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            <tfoot>
              <tr>
                <td>รวมทั้งหมด</td>
                <td className="num">{fmtNum(sum.soldKg)}</td>
                <td className="num">
                  {sum.soldKg > 0 ? moneyShort(sum.salesBaht / sum.soldKg) : '0.00'}
                </td>
                <td className="num">
                  <b>{moneyShort(sum.salesBaht)}</b>
                </td>
                <td className="num cost">—</td>
                <td className="num cost">
                  <b>{moneyShort(sum.costBaht)}</b>
                </td>
                <td className={`num profit ${profitCls(sum.profitBaht)}`}>
                  <b>{moneyShort(sum.profitBaht)}</b>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
};
