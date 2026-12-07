'use client';

import { useEffect, useState } from 'react';
import { useLocale } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useFormatDate } from '@/hooks/useFormatDate';
import { useFormatNumber } from '@/hooks/useFormatNumber';
import api from '@/lib/api';

type Range = { from: string; to: string };
type Summary = Range & {
  purchasing_customers: number;
  repeat_customers: number;
  purchases: number;
  last_purchase_at: string | null;
};

export function CustomerPurchaseInsights({ refreshKey }: { refreshKey: number }) {
  const thai = useLocale().startsWith('th');
  const { formatDate } = useFormatDate();
  const formatNumber = useFormatNumber();
  const [requested, setRequested] = useState<Range | null>(null);
  const [edited, setEdited] = useState<Range | null>(null);
  const [resolved, setResolved] = useState<{
    request: Range | null;
    key: number;
    data: Summary | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .get<Summary>('/customers/purchase-insights', {
        params: requested ?? undefined,
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResolved({ request: requested, key: refreshKey, data });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setResolved({ request: requested, key: refreshKey, data: null });
      });
    return () => controller.abort();
  }, [requested, refreshKey]);

  const settled = resolved?.request === requested && resolved?.key === refreshKey;
  const summary = settled ? resolved?.data : null;
  const form = edited ?? resolved?.data ?? { from: '', to: '' };
  const rate = summary?.purchasing_customers
    ? Math.round((100 * summary.repeat_customers) / summary.purchasing_customers)
    : null;
  const cards = summary
    ? [
        [thai ? 'ลูกค้าที่ซื้อ' : 'Purchasing customers', formatNumber(summary.purchasing_customers)],
        [
          thai ? 'ลูกค้าที่ซื้อซ้ำ' : 'Repeat customers',
          rate === null
            ? '–'
            : `${formatNumber(summary.repeat_customers)} (${formatNumber(rate)}%)`,
        ],
        [thai ? 'ออเดอร์ที่ชำระแล้ว' : 'Paid orders', formatNumber(summary.purchases)],
        [
          thai ? 'ซื้อครั้งล่าสุดในช่วงนี้' : 'Last purchase in range',
          formatDate(summary.last_purchase_at) || '–',
        ],
      ]
    : [];

  return (
    <section
      className="mb-4 shrink-0 rounded-xl border border-border bg-card p-4"
      aria-labelledby="customer-insights-title"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="customer-insights-title" className="font-semibold text-foreground">
            {thai ? 'ภาพรวมลูกค้าที่กลับมาซื้อ' : 'Customer purchase insights'}
          </h2>
          <p className="text-sm text-muted-foreground">
            {thai
              ? 'ซื้อซ้ำ = ชำระอย่างน้อย 2 ออเดอร์ในช่วงที่เลือก'
              : 'Repeat customers paid for at least two orders in the selected period.'}
          </p>
        </div>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setRequested({ from: form.from, to: form.to });
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {thai ? 'ตั้งแต่' : 'From'}
            <input
              type="date"
              required
              value={form.from}
              onChange={(e) => setEdited({ from: e.target.value, to: form.to })}
              className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {thai ? 'ถึง' : 'To'}
            <input
              type="date"
              required
              value={form.to}
              min={form.from || undefined}
              onChange={(e) => setEdited({ from: form.from, to: e.target.value })}
              className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
            />
          </label>
          <Button type="submit" size="sm" disabled={!form.from || !form.to || form.from > form.to}>
            {thai ? 'ดูช่วงนี้' : 'Apply'}
          </Button>
        </form>
      </div>

      <div className="mt-3" role="status">
        {!settled ? (
          <p className="text-sm text-muted-foreground">{thai ? 'กำลังโหลด…' : 'Loading…'}</p>
        ) : !summary ? (
          <p className="text-sm text-muted-foreground">
            {thai
              ? 'โหลดไม่ได้ โปรดตรวจช่วงวันที่ (ไม่เกิน 365 วัน) แล้วลองอีกครั้ง'
              : 'Could not load insights. Check the dates (up to 365 days) and try again.'}
          </p>
        ) : (
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {cards.map(([label, value]) => (
              <div key={label} className="rounded-lg bg-muted/50 p-2.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}
