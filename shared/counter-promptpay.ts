import { promptPayPayload } from './payment-qr';

export const COUNTER_PROMPTPAY_SETTING = 'counter_promptpay_config';

export type CounterPromptPayConfig = { methodId: number; phone: string };

export function normalizeCounterPromptPayConfig(value: unknown): CounterPromptPayConfig | null {
  if (!value || typeof value !== 'object') return null;
  const { methodId, phone } = value as Partial<CounterPromptPayConfig>;
  if (
    typeof methodId !== 'number' ||
    !Number.isSafeInteger(methodId) ||
    methodId <= 0 ||
    typeof phone !== 'string' ||
    phone.length > 24
  )
    return null;
  const normalized = phone.trim().replace(/[ -]/g, '').replace(/^\+66/, '0');
  if (!/^0\d{9}$/.test(normalized) || !promptPayPayload({ target: normalized }).ok) return null;
  return { methodId, phone: normalized };
}

export function counterPromptPayPayload(
  config: CounterPromptPayConfig,
  currency: string | null,
  methodId: number,
  satang: number,
): string | null {
  if (
    currency !== 'THB' ||
    config.methodId !== methodId ||
    !Number.isSafeInteger(satang) ||
    satang < 1 ||
    satang > 999_999_999_999
  )
    return null;
  const amount = `${Math.floor(satang / 100)}.${String(satang % 100).padStart(2, '0')}`;
  const payload = promptPayPayload({ target: config.phone, amount });
  return payload.ok ? payload.payload : null;
}
