'use client';

import { useEffect, useState } from 'react';
import { useLocale } from 'use-intl';
import { QrCode } from 'lucide-react';
import api from '@/lib/api';

export function CounterPromptPay({
  currency,
  tenders,
  dueSatang,
  disabled,
  formatAmount,
}: {
  currency: string;
  tenders: { methodId?: number; satang: number }[];
  dueSatang: number;
  disabled: boolean;
  formatAmount: (amount: number) => string;
}) {
  const thai = useLocale().startsWith('th');
  const [methodId, setMethodId] = useState<number | null>(null);
  const [result, setResult] = useState<{ key: string; image: string | null } | null>(null);

  useEffect(() => {
    if (currency !== 'THB') return;
    const controller = new AbortController();
    void api
      .get('/payment-methods/counter-promptpay', { signal: controller.signal })
      .then(({ data }) => setMethodId(typeof data.methodId === 'number' ? data.methodId : null))
      .catch(() => {
        if (!controller.signal.aborted) setMethodId(null);
      });
    return () => controller.abort();
  }, [currency]);

  const other = tenders.reduce(
    (sum, row) => (row.methodId === methodId ? sum : sum + row.satang),
    0,
  );
  const satang = tenders.reduce(
    (sum, row) => (row.methodId === methodId ? sum + row.satang : sum),
    0,
  );
  const key =
    currency === 'THB' &&
    methodId !== null &&
    !disabled &&
    Number.isSafeInteger(satang) &&
    satang > 0 &&
    satang <= dueSatang - other
      ? `${methodId}:${satang}`
      : null;

  useEffect(() => {
    if (key === null || methodId === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api
        .get('/payment-methods/counter-promptpay/qr', {
          params: { methodId, satang },
          signal: controller.signal,
        })
        .then(({ data }) => {
          if (!controller.signal.aborted)
            setResult({
              key,
              image:
                typeof data.image === 'string' && data.image.startsWith('data:image/png;base64,')
                  ? data.image
                  : null,
            });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ key, image: null });
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, methodId, satang]);

  if (key === null) return null;
  const label = thai ? 'สแกนจ่ายผ่าน PromptPay' : 'Scan to pay with PromptPay';
  const current = result?.key === key ? result : null;
  return (
    <section
      className="my-2 rounded-xl border border-border bg-card p-3 text-center"
      aria-live="polite"
    >
      <h3 className="flex items-center justify-center gap-2 text-sm font-semibold">
        <QrCode aria-hidden="true" className="size-4" /> {label}
      </h3>
      <p className="mt-1 text-base font-semibold tabular-nums">{formatAmount(satang / 100)}</p>
      {current?.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="mx-auto block size-40 rounded-md bg-white"
          src={current.image}
          alt={label}
        />
      ) : (
        <p className="my-2 text-xs text-muted-foreground">
          {current
            ? thai
              ? 'สร้าง QR ไม่สำเร็จ'
              : 'QR unavailable'
            : thai
              ? 'กำลังสร้าง QR…'
              : 'Generating QR…'}
        </p>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        {thai
          ? 'ตรวจเงินเข้าก่อนกดยืนยันการชำระเงิน'
          : 'Check that the transfer arrived before confirming payment.'}
      </p>
    </section>
  );
}
