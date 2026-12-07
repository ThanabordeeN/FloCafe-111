'use client';

import { useEffect, useState } from 'react';
import { useLocale } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import type { CustomPaymentMethod } from '@/lib/payment-methods';

export function CounterPromptPaySettings({ methods }: { methods: CustomPaymentMethod[] }) {
  const thai = useLocale().startsWith('th');
  const label = thai ? 'QR PromptPay ที่เคาน์เตอร์' : 'Counter PromptPay QR';
  const [available, setAvailable] = useState(false);
  const [methodId, setMethodId] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .get('/payment-methods/counter-promptpay', { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setAvailable(data.available === true);
        setMethodId(data.config ? String(data.config.methodId) : '');
        setPhone(data.config?.phone ?? '');
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  if (!available) return null;

  const save = async (disable: boolean) => {
    setBusy(true);
    try {
      const { data } = await api.put('/payment-methods/counter-promptpay', {
        config: disable ? null : { methodId: Number(methodId), phone },
      });
      setMethodId(data.config ? String(data.config.methodId) : '');
      setPhone(data.config?.phone ?? '');
      toast.success(thai ? 'บันทึกแล้ว' : 'Saved');
    } catch {
      toast.error(
        thai
          ? 'บันทึกไม่ได้ กรุณาตรวจวิธีชำระและเบอร์มือถือ'
          : 'Could not save. Check the payment method and mobile number.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-5 space-y-2 rounded-lg border border-border p-3">
      <h3 className="font-semibold">{label}</h3>
      <p className="text-sm text-muted-foreground">
        {thai
          ? 'เลือกวิธีชำระเงินที่สร้างไว้ และกรอกเบอร์มือถือที่ลงทะเบียน PromptPay ของร้าน เลขจะอยู่ใน QR ที่ลูกค้าสแกน'
          : 'Select a custom payment method and enter the store’s registered PromptPay mobile number. The number is encoded in the QR.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <select
          aria-label={thai ? 'วิธีชำระเงิน' : 'Payment method'}
          value={methodId}
          disabled={busy}
          onChange={(e) => setMethodId(e.target.value)}
          className="rounded-md border border-border bg-background px-2 py-1"
        >
          <option value="">{thai ? 'เลือกวิธีชำระเงิน' : 'Select payment method'}</option>
          {methods
            .filter((method) => method.is_active)
            .map((method) => (
              <option key={method.id} value={method.id}>
                {method.name}
              </option>
            ))}
        </select>
        <input
          aria-label={thai ? 'เบอร์มือถือ PromptPay ของร้าน' : 'Store PromptPay mobile number'}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          maxLength={24}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          disabled={busy}
          className="rounded-md border border-border bg-background px-2 py-1"
        />
        <Button
          type="button"
          disabled={busy || !methodId || !phone.trim()}
          onClick={() => void save(false)}
        >
          {thai ? 'บันทึก' : 'Save'}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void save(true)}>
          {thai ? 'ปิด QR' : 'Disable QR'}
        </Button>
      </div>
    </section>
  );
}
