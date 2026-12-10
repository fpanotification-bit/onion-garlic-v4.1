import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  X,
  XCircle,
} from 'lucide-react';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  text: string;
}

export const ToastContainer: React.FC<{
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full px-4 sm:px-0 pointer-events-none">
      {toasts.map((t) => {
        const styles =
          t.type === 'success'
            ? 'bg-[#0F766E] text-white border-[#0D625B]'
            : t.type === 'error'
              ? 'bg-[#C0392B] text-white border-[#A32F23]'
              : t.type === 'warning'
                ? 'bg-[#9A5B13] text-white border-[#7F4A0E]'
                : 'bg-[#4B4256] text-white border-[#3B3345]';
        const Icon =
          t.type === 'success'
            ? CheckCircle2
            : t.type === 'error'
              ? XCircle
              : t.type === 'warning'
                ? AlertTriangle
                : Info;
        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-xl border shadow-lg text-sm ${styles}`}
            role="status"
          >
            <Icon className="w-4 h-4 mt-0.5 shrink-0" />
            <span className="flex-1 leading-relaxed">{t.text}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="opacity-70 hover:opacity-100 p-0.5"
              aria-label="ปิดการแจ้งเตือน"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};

export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, subtitle, maxWidthClass = 'max-w-xl', children }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-[#241F2B]/55 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div
        className={`bg-white border border-[#ECE7E1] rounded-[22px] w-full ${maxWidthClass} shadow-[0_24px_60px_rgba(59,48,72,0.18)] overflow-hidden my-auto`}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#ECE7E1] bg-[#FAF8F5]">
          <div>
            <h3 className="text-lg font-bold text-[#241F2B]">{title}</h3>
            {subtitle && <p className="text-xs text-[#766E80] mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#766E80] hover:text-[#241F2B] hover:bg-[#EFEAE4] transition-colors"
            aria-label="ปิดหน้าต่าง"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 max-h-[80vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
};

export const ConfirmModal: React.FC<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({
  open,
  title,
  message,
  confirmLabel = 'ยืนยัน',
  cancelLabel = 'ยกเลิก',
  variant = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}) => {
  if (!open) return null;
  const btnStyle =
    variant === 'danger'
      ? 'bg-[#C0392B] hover:bg-[#A32F23] text-white'
      : variant === 'warning'
        ? 'bg-[#9A5B13] hover:bg-[#7F4A0E] text-white'
        : 'bg-[#4B4256] hover:bg-[#5B5168] text-white';

  return (
    <Modal open={open} onClose={onCancel} title={title} maxWidthClass="max-w-md">
      <div className="space-y-5">
        <div className="flex items-start gap-3 text-sm text-[#493F52] leading-relaxed">
          <AlertTriangle
            className={`w-5 h-5 shrink-0 mt-0.5 ${
              variant === 'danger'
                ? 'text-[#C0392B]'
                : variant === 'warning'
                  ? 'text-[#9A5B13]'
                  : 'text-[#4B4256]'
            }`}
          />
          <p className="whitespace-pre-line">{message}</p>
        </div>
        <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#ECE7E1]">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium rounded-xl border border-[#DFD8CF] text-[#241F2B] hover:bg-[#FAF8F5] transition-colors disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2 text-sm font-semibold rounded-xl transition-colors disabled:opacity-50 ${btnStyle}`}
          >
            {busy ? 'กำลังดำเนินการ...' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
};

export const StatusBadge: React.FC<{
  status: string;
}> = ({ status }) => {
  let style = 'bg-[#F5F2ED] text-[#493F52] border-[#ECE7E1]';
  let Icon = Clock;

  if (
    status === 'เก็บครบแล้ว' ||
    status === 'เก็บแล้ว' ||
    status === 'ตัดบิลครบ' ||
    status === 'ชดเชยแล้ว' ||
    status === 'ใช้งาน'
  ) {
    style = 'bg-[#DAF3EB] text-[#0F766E] border-[#B6E6D8]';
    Icon = CheckCircle2;
  } else if (
    status === 'เก็บบางส่วน' ||
    status === 'ตัดบิลบางส่วน' ||
    status === 'รอดำเนินการ' ||
    status === 'รอตัดบิล'
  ) {
    style = 'bg-[#FEF3C7] text-[#92400E] border-[#F6DF9D]';
    Icon = Clock;
  } else if (
    status === 'ยังไม่เก็บ' ||
    status === 'ค้างเก็บ' ||
    status === 'เกินจำนวน' ||
    status === 'ไม่อนุมัติ' ||
    status === 'ปิดใช้งาน'
  ) {
    style = 'bg-[#FDECEB] text-[#C0392B] border-[#F5C9C6]';
    Icon = AlertTriangle;
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-xs font-medium whitespace-nowrap ${style}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{status}</span>
    </span>
  );
};

export const EmptyState: React.FC<{
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ title, description, actionLabel, onAction }) => (
  <div className="flex flex-col items-center justify-center text-center py-12 px-6 border border-dashed border-[#DFD8CF] rounded-2xl bg-[#FAF8F5]">
    <h4 className="text-base font-bold text-[#241F2B]">{title}</h4>
    <p className="text-sm text-[#766E80] mt-1 max-w-md">{description}</p>
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="mt-4 px-4 py-2 text-sm font-semibold rounded-xl bg-[#4B4256] text-white hover:bg-[#5B5168] transition-colors whitespace-nowrap"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

export interface ChartPoint {
  label: string;
  purchases: number;
  sales: number;
  collections: number;
  expenses: number;
}

export const TrendChart: React.FC<{ data: ChartPoint[] }> = ({ data }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-[#766E80]">
        ยังไม่มีข้อมูลสำหรับแสดงกราฟในช่วงเวลานี้
      </div>
    );
  }

  const maxVal = Math.max(
    1,
    ...data.flatMap((d) => [d.purchases, d.sales, d.collections, d.expenses])
  );
  const height = 220;
  const paddingTop = 16;
  const paddingBottom = 34;
  const usableHeight = height - paddingTop - paddingBottom;
  const groupWidth = Math.max(62, Math.floor(720 / Math.max(data.length, 1)));
  const svgWidth = Math.max(640, data.length * groupWidth + 40);

  const fmt = (n: number) =>
    new Intl.NumberFormat('th-TH', { maximumFractionDigits: 0 }).format(n);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[#493F52]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-[#8C7FA0] inline-block" /> ซื้อสินค้า
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-[#4B4256] inline-block" /> ขาย (ตัดบิล)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-[#0F766E] inline-block" /> เก็บเงินจริง
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-[#EF7976] inline-block" /> ค่าใช้จ่าย
          </span>
        </div>
        {hoveredIdx !== null && data[hoveredIdx] && (
          <div className="text-xs font-medium text-[#241F2B] tabular-nums bg-[#FAF6F0] border border-[#ECE3D5] px-3 py-1 rounded-lg">
            {data[hoveredIdx].label}: ซื้อ {fmt(data[hoveredIdx].purchases)} · ขาย{' '}
            {fmt(data[hoveredIdx].sales)} · เก็บเงิน {fmt(data[hoveredIdx].collections)} · จ่าย{' '}
            {fmt(data[hoveredIdx].expenses)} บ.
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${svgWidth} ${height}`}
          className="w-full min-w-[540px] h-[220px]"
          role="img"
          aria-label="กราฟแนวโน้มการซื้อ การขาย การเก็บเงิน และค่าใช้จ่าย"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = paddingTop + usableHeight * (1 - ratio);
            return (
              <g key={ratio}>
                <line
                  x1={16}
                  y1={y}
                  x2={svgWidth - 16}
                  y2={y}
                  stroke="#ECE7E1"
                  strokeDasharray={ratio === 0 ? undefined : '3 3'}
                />
                <text
                  x={16}
                  y={y - 3}
                  fontSize="10"
                  fill="#766E80"
                  className="tabular-nums"
                >
                  {fmt(maxVal * ratio)}
                </text>
              </g>
            );
          })}

          {data.map((pt, i) => {
            const gx = 32 + i * groupWidth;
            const bw = Math.min(11, Math.max(6, Math.floor((groupWidth - 18) / 4)));
            const bars = [
              { val: pt.purchases, color: '#8C7FA0' },
              { val: pt.sales, color: '#4B4256' },
              { val: pt.collections, color: '#0F766E' },
              { val: pt.expenses, color: '#EF7976' },
            ];
            return (
              <g
                key={pt.label}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                {hoveredIdx === i && (
                  <rect
                    x={gx - 4}
                    y={paddingTop}
                    width={bw * 4 + 14}
                    height={usableHeight}
                    fill="#FAF6F0"
                    rx={4}
                  />
                )}
                {bars.map((b, bi) => {
                  const bh = Math.max(b.val > 0 ? 3 : 0, (b.val / maxVal) * usableHeight);
                  const by = paddingTop + usableHeight - bh;
                  return (
                    <rect
                      key={bi}
                      x={gx + bi * (bw + 2)}
                      y={by}
                      width={bw}
                      height={bh}
                      fill={b.color}
                      rx={2}
                    />
                  );
                })}
                <text
                  x={gx + (bw * 4 + 6) / 2}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize="10.5"
                  fill="#493F52"
                >
                  {pt.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export interface MultiSelectOption {
  value: string;
  label: string;
}

export const MultiSelect: React.FC<{
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  allLabel?: string;
}> = ({ options, selected, onChange, allLabel = 'ทั้งหมด' }) => {
  const [open, setOpen] = useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, [open]);

  const selSet = new Set(selected);
  const selectedLabels = options.filter((o) => selSet.has(o.value)).map((o) => o.label);
  const btnText =
    selectedLabels.length === 0
      ? allLabel
      : selectedLabels.length <= 2
        ? selectedLabels.join(', ')
        : `${selectedLabels.slice(0, 2).join(', ')} +${selectedLabels.length - 2}`;

  const toggleVal = (val: string) => {
    if (selSet.has(val)) {
      onChange(selected.filter((x) => x !== val));
    } else {
      onChange([...selected, val]);
    }
  };

  return (
    <div ref={rootRef} className={`ms ${open ? 'open' : ''}`}>
      <button
        type="button"
        className={`ms-btn ${selectedLabels.length > 0 ? 'has' : ''}`}
        onClick={() => setOpen((o) => !o)}
      >
        {btnText}
      </button>
      {open && (
        <div className="ms-menu" onClick={(e) => e.stopPropagation()}>
          <div className="ms-actions">
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => onChange(options.map((o) => o.value))}
            >
              เลือกทั้งหมด
            </button>
            <button
              type="button"
              className="v4-btn secondary small"
              onClick={() => onChange([])}
            >
              ล้าง
            </button>
          </div>
          {options.map((o) => (
            <label key={o.value} className="ms-opt">
              <input
                type="checkbox"
                checked={selSet.has(o.value)}
                onChange={() => toggleVal(o.value)}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
};

export const FlowBar: React.FC<{
  active: 'dashboard' | 'purchases' | 'stock' | 'loads' | 'billing' | 'collections';
  onNavigate?: (page: 'purchases' | 'stock' | 'loads' | 'billing' | 'collections') => void;
}> = ({ active, onNavigate }) => {
  const steps: {
    id: 'purchases' | 'stock' | 'loads' | 'billing' | 'collections';
    n: number;
    label: string;
  }[] = [
    { id: 'purchases', n: 1, label: 'บันทึกซื้อ' },
    { id: 'stock', n: 2, label: 'ดูสต็อก' },
    { id: 'loads', n: 3, label: 'ขึ้นรถ ตัดสต็อก' },
    { id: 'billing', n: 4, label: 'ตัดบิลกลับ' },
    { id: 'collections', n: 5, label: 'เก็บเงิน' },
  ];

  return (
    <div className="flow">
      {steps.map((s) => (
        <button
          key={s.id}
          type="button"
          onClick={() => onNavigate?.(s.id)}
          className={`step ${s.id === active ? 'active' : ''}`}
        >
          <b>{s.n}.</b>
          {s.label}
        </button>
      ))}
    </div>
  );
};

