'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Gift } from 'lucide-react';
import { useLocale } from 'use-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { useCartStore } from '@/store/cart';

type RedeemResult = { customerId: string; customerName: string; points: number };
type LinkCode = { code: string; expiresAt: string };

export function MembershipStaffAction({
  onOpenChange,
}: {
  onOpenChange?: (open: boolean) => void;
}) {
  const locale = useLocale();
  const thai = locale.startsWith('th');
  const tenant = useAuthStore((s) => s.currentTenant);
  const customer = useCartStore((s) => s.customer);
  const setCustomer = useCartStore((s) => s.setCustomer);
  const canLink = tenantCan(tenant, 'customers.edit');
  const canVerify = tenantCan(tenant, 'payments.take');
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [link, setLink] = useState<LinkCode | null>(null);
  const [verified, setVerified] = useState<RedeemResult | null>(null);
  const normalizedCode = code.replace(/\s+/g, '').toUpperCase();
  const label = thai ? 'สมาชิก LINE' : 'LINE membership';

  useEffect(() => {
    if (!canLink && !canVerify) return;
    const controller = new AbortController();
    void api
      .get('/membership/status', { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setEnabled(data.enabled === true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setEnabled(false);
      });
    return () => controller.abort();
  }, [canLink, canVerify, tenant?.id]);

  if (!enabled || (!canLink && !canVerify)) return null;

  const changeOpen = (next: boolean) => {
    if (busy && !next) return;
    setOpen(next);
    onOpenChange?.(next);
    if (!next) {
      setCode('');
      setLink(null);
      setVerified(null);
      setError('');
    }
  };
  const failed = thai ? 'ทำรายการไม่สำเร็จ กรุณาลองใหม่' : 'Could not complete the request. Try again.';

  const generateLink = async () => {
    if (!customer || busy) return;
    setBusy(true);
    setError('');
    setLink(null);
    try {
      const { data } = await api.post('/membership/link-codes', {
        customerId: String(customer.id),
      });
      if (typeof data.code !== 'string' || Number.isNaN(Date.parse(data.expiresAt)))
        throw new Error();
      setLink({ code: data.code, expiresAt: data.expiresAt });
    } catch {
      setError(failed);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !/^[A-F0-9]{16}$/.test(normalizedCode)) return;
    setBusy(true);
    setError('');
    setVerified(null);
    try {
      const { data } = await api.post('/membership/redeem-codes/verify', { code: normalizedCode });
      if (
        typeof data.customerId !== 'string' ||
        typeof data.customerName !== 'string' ||
        !Number.isSafeInteger(data.points) ||
        data.points <= 0
      )
        throw new Error();
      setVerified(data);
      setCode('');
    } catch {
      setError(
        thai
          ? 'รหัสใช้ไม่ได้ หมดอายุ หรือแต้มไม่พอ กรุณาให้ลูกค้าสร้างใหม่'
          : 'The code could not be verified. Ask the member to generate a new one.',
      );
    } finally {
      setBusy(false);
    }
  };

  const selectVerified = async () => {
    if (!verified || busy) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await api.get(`/customers/${encodeURIComponent(verified.customerId)}`);
      if (String(data.customer?.id) !== verified.customerId) throw new Error();
      setCustomer(data.customer);
    } catch {
      setError(
        thai
          ? 'เลือกลูกค้าอัตโนมัติไม่ได้ ให้ค้นหาชื่อจากช่องลูกค้า'
          : 'Could not select the member. Find them using customer search.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" aria-label={label}>
          <Gift className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{label}</span>
        </Button>
      </DialogTrigger>
      <DialogContent aria-busy={busy}>
        <DialogTitle>{label}</DialogTitle>
        <DialogDescription>
          {thai
            ? 'ผูกบัญชีเดิม หรือเช็กรหัสแลกแต้มที่ลูกค้าแสดง'
            : 'Link an existing customer or verify a member’s redemption code.'}
        </DialogDescription>
        {canLink && (
          <section className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-semibold">
              {thai ? 'ผูกลูกค้าเดิม' : 'Link an existing customer'}
            </h3>
            <p className="text-sm text-muted-foreground">
              {customer
                ? customer.name
                : thai
                  ? 'เลือกลูกค้าที่เคาน์เตอร์ก่อน'
                  : 'Select a customer first.'}
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={!customer || busy}
              onClick={() => void generateLink()}
            >
              {thai ? 'สร้างรหัสผูกบัญชี' : 'Generate linking code'}
            </Button>
            {link && (
              <div role="status" className="space-y-1">
                <code dir="ltr" className="rounded bg-muted px-2 py-1 text-sm">
                  {link.code}
                </code>
                <p className="text-xs text-muted-foreground">
                  {thai
                    ? 'ให้เจ้าของบัญชีกรอกรหัสใน LINE · หมดอายุ '
                    : 'Give the code to the account holder · Expires '}
                  {new Date(link.expiresAt).toLocaleTimeString(locale, {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
              </div>
            )}
          </section>
        )}
        {canVerify && (
          <section className="space-y-2 rounded-lg border p-3">
            <form className="space-y-2" onSubmit={(event) => void verify(event)}>
              <label htmlFor="flo111-member-redeem" className="text-sm font-semibold">
                {thai ? 'รหัสแลกแต้มจากลูกค้า' : 'Member redemption code'}
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="flo111-member-redeem"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={24}
                  disabled={busy}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1"
                />
                <Button type="submit" disabled={busy || !/^[A-F0-9]{16}$/.test(normalizedCode)}>
                  {thai ? 'ตรวจรหัส' : 'Verify code'}
                </Button>
              </div>
            </form>
            {verified && (
              <div role="status" className="space-y-2 text-sm">
                <p className="font-semibold">
                  {verified.customerName} · {verified.points.toLocaleString(locale)}{' '}
                  {thai ? 'แต้ม' : 'points'}
                </p>
                <p className="text-muted-foreground">
                  {thai
                    ? 'ตรวจรหัสแล้ว แต่ยังไม่หักแต้ม ให้ใช้วิธีชำระด้วยแต้มในบิลตามจำนวนที่ยืนยันไว้'
                    : 'Code verified. No points deducted yet. Use the existing wallet tender for the verified amount.'}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || String(customer?.id) === verified.customerId}
                  onClick={() => void selectVerified()}
                >
                  {String(customer?.id) === verified.customerId
                    ? thai
                      ? 'เลือกแล้ว'
                      : 'Selected'
                    : customer
                      ? thai
                        ? 'เปลี่ยนเป็นสมาชิกคนนี้'
                        : 'Switch to this member'
                      : thai
                        ? 'เลือกสมาชิกคนนี้'
                        : 'Select this member'}
                </Button>
              </div>
            )}
          </section>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
