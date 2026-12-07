import type { Database } from 'better-sqlite3';
import { businessDateForInstant, dayBoundsInTimezone } from '../../shared/business-date';

const DAY = 86_400_000;
const MAX_DAYS = 365;

function calendarDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    ? parsed
    : null;
}

export function purchaseInsightsWindow(
  from: unknown,
  to: unknown,
  timezone: string,
  startTime: string,
  now = new Date(),
) {
  const today = businessDateForInstant({ instant: now, timezone, startTime });
  const defaultFrom = new Date(Date.parse(`${today}T00:00:00Z`) - 29 * DAY)
    .toISOString()
    .slice(0, 10);
  const start = from === undefined && to === undefined ? defaultFrom : from;
  const end = from === undefined && to === undefined ? today : to;
  const startDate = calendarDate(start);
  const endDate = calendarDate(end);
  if (!startDate || !endDate) return null;
  const days = (endDate.getTime() - startDate.getTime()) / DAY + 1;
  if (days < 1 || days > MAX_DAYS) return null;
  const fromDate = startDate.toISOString().slice(0, 10);
  const toDate = endDate.toISOString().slice(0, 10);
  return {
    from: fromDate,
    to: toDate,
    startsAt: dayBoundsInTimezone(fromDate, timezone, startTime)[0],
    endsAt: dayBoundsInTimezone(toDate, timezone, startTime)[1],
  };
}

export const CUSTOMER_PURCHASE_INSIGHTS_SQL = `
WITH purchases AS (
  SELECT COALESCE(b.customer_id, o.customer_id) AS customer_id, b.order_id,
    MAX(COALESCE(NULLIF(b.paid_at, ''), b.created_at)) AS purchased_at
  FROM bills b JOIN orders o ON o.id = b.order_id
  WHERE b.payment_status IN ('paid', 'partially_refunded')
    AND o.status NOT IN ('cancelled', 'canceled', 'voided', 'refunded')
    AND COALESCE(b.customer_id, o.customer_id) IS NOT NULL
    AND COALESCE(NULLIF(b.paid_at, ''), b.created_at) >= @startsAt
    AND COALESCE(NULLIF(b.paid_at, ''), b.created_at) < @endsAt
    AND ROUND(COALESCE(b.paid_amount, 0) * @minorFactor) >
      COALESCE((SELECT SUM(r.amount_cents) FROM refunds r WHERE r.bill_id = b.id), 0)
  GROUP BY COALESCE(b.customer_id, o.customer_id), b.order_id
), buyers AS (
  SELECT customer_id, COUNT(*) AS purchases_count, MAX(purchased_at) AS last_purchase_at
  FROM purchases
  GROUP BY customer_id
)
SELECT COUNT(*) AS purchasing_customers,
       COALESCE(SUM(purchases_count >= 2), 0) AS repeat_customers,
       COALESCE(SUM(purchases_count), 0) AS purchases,
       MAX(last_purchase_at) AS last_purchase_at
FROM buyers
`;

export function getCustomerPurchaseInsights(
  db: Database,
  range: NonNullable<ReturnType<typeof purchaseInsightsWindow>>,
  minorFactor: number,
) {
  const row = db.prepare(CUSTOMER_PURCHASE_INSIGHTS_SQL).get({
    startsAt: range.startsAt,
    endsAt: range.endsAt,
    minorFactor,
  }) as {
    purchasing_customers: number;
    repeat_customers: number;
    purchases: number;
    last_purchase_at: string | null;
  };
  return { ...row, from: range.from, to: range.to };
}
