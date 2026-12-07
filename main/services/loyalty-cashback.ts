import type Database from 'better-sqlite3';

// Wallet credit and tender units share the same conversion.
export const LOYALTY_REDEMPTION_RATE = 1;

export function calculateCashback(
  db: Database.Database,
  bill: {
    order_id: number | string;
    split_group_id?: string | number | null;
    subtotal?: number | null;
  },
  customerId: string | null,
): number {
  if (!customerId) return 0;
  const enabled = (
    db.prepare(`SELECT value FROM settings WHERE key = 'loyalty_enabled'`).get() as
      | { value?: string }
      | undefined
  )?.value;
  if (enabled !== 'true' && enabled !== '1') return 0;
  const globalRate = parseFloat(
    (
      db.prepare(`SELECT value FROM settings WHERE key = 'global_cashback_percent'`).get() as
        | { value?: string }
        | undefined
    )?.value || '0',
  );
  const order = db
    .prepare('SELECT subtotal, discount_amount FROM orders WHERE id = ?')
    .get(bill.order_id) as { subtotal: number; discount_amount: number } | undefined;
  const items = db
    .prepare(
      `SELECT oi.subtotal, p.cb_percent FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? AND oi.status NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')`,
    )
    .all(bill.order_id) as { subtotal: number; cb_percent: number | null }[];
  const fullOrderCashback = items.reduce((sum, item) => {
    const discountShare =
      order && order.discount_amount > 0 && order.subtotal > 0
        ? (order.discount_amount * item.subtotal) / order.subtotal
        : 0;
    const rate = item.cb_percent !== null ? item.cb_percent : globalRate;
    return (
      sum +
      (rate > 0
        ? Math.floor((Math.max(0, item.subtotal - discountShare) * rate) / 100) *
          LOYALTY_REDEMPTION_RATE
        : 0)
    );
  }, 0);
  const splitRatio =
    order && Number(order.subtotal) > 0 && bill.split_group_id
      ? Math.min(1, Number(bill.subtotal || 0) / Number(order.subtotal))
      : 1;
  return Math.floor(fullOrderCashback * splitRatio);
}
