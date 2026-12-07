import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getDatabase, isDatabaseMaintenanceActive, now } from '../db';
import { isDemoMode } from '../demo/runtime';
import { calculateCashback } from './loyalty-cashback';

const DAY = 24 * 60 * 60 * 1000;
type Db = Database.Database;
type Customer = { id: string; name: string };
type Bill = {
  id: number;
  order_id: number;
  customer_id: string | null;
  order_customer_id: string | null;
  subtotal: number;
  total: number;
  payment_details: string | null;
  split_group_id: string | null;
  paid_ms: number;
};
type Claim = {
  bill_id: number;
  token_hash: string;
  token_nonce: string;
  expires_at: number;
  points_eligible: number;
  claimed_customer_id: string | null;
  points_earned: number;
  points_reversed: number;
  claimed_at: string | null;
  reversed_at: string | null;
};
type Code = { customer_id: string; points: number; expires_at: number };
export type MembershipConfig = { publicOrigin: string; channelId: string; secret: string };

export class MembershipError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

const fail = (code: string, status: number): never => {
  throw new MembershipError(code, status);
};
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

export function membershipConfig(env: NodeJS.ProcessEnv = process.env): MembershipConfig | null {
  if (env.FLO_MEMBERSHIP_ENABLED !== '1') return null;
  const url = env.FLO_MEMBERSHIP_PUBLIC_ORIGIN;
  const channelId = env.FLO_MEMBERSHIP_LINE_CHANNEL_ID;
  const secret = env.FLO_MEMBERSHIP_CLAIM_SECRET;
  if (
    !url ||
    !channelId ||
    !/^\d{5,20}$/.test(channelId) ||
    !secret ||
    !/^[a-f\d]{64}$/i.test(secret)
  )
    return null;
  try {
    const origin = new URL(url);
    if (
      origin.protocol !== 'https:' ||
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    )
      return null;
    return { publicOrigin: origin.origin, channelId, secret };
  } catch {
    return null;
  }
}

export function membershipEnabled(db: Db): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'loyalty_enabled'").get() as
    | { value: string }
    | undefined;
  return row?.value === 'true' || row?.value === '1';
}

function activeCustomer(db: Db, id: string): Customer | undefined {
  return db.prepare('SELECT id, name FROM customers WHERE id = ? AND is_active = 1').get(id) as
    | Customer
    | undefined;
}

function customerBySubject(db: Db, subjectHash: string): Customer | undefined {
  return db
    .prepare(`
    SELECT c.id, c.name FROM member_line_identities i JOIN customers c ON c.id=i.customer_id
    WHERE i.subject_hash=? AND c.is_active=1
  `)
    .get(subjectHash) as Customer | undefined;
}

export function memberBalance(db: Db, customerId: string): number {
  const balance = db
    .prepare(`
    SELECT COALESCE(SUM(CASE WHEN type='debit' THEN -amount
      WHEN type='credit' AND (expires_at IS NULL OR expires_at > datetime('now')) THEN amount
      ELSE 0 END), 0) AS points FROM loyalty_ledger WHERE customer_id=?
  `)
    .get(customerId) as { points: number };
  return Math.max(0, balance.points);
}

function profile(db: Db, customer: Customer) {
  return { name: customer.name, points: memberBalance(db, customer.id) };
}

function codeHash(code: unknown, errorCode = 'code_unavailable'): string {
  if (typeof code !== 'string' || code.length > 64) return fail(errorCode, 409);
  const normalized = code.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-F0-9]{16}$/.test(normalized)) return fail(errorCode, 409);
  return hash(normalized);
}

function issueCode(db: Db, kind: 'link' | 'redeem', customerId: string, points: number) {
  const current = Date.now();
  // Bound expired-code collection even for stores with long offline periods.
  db.prepare(
    'DELETE FROM member_codes WHERE code_hash IN (SELECT code_hash FROM member_codes WHERE expires_at < ? LIMIT 200)',
  ).run(current - DAY);
  const code = randomBytes(8).toString('hex').toUpperCase();
  const expiresAt = current + (kind === 'link' ? 10 : 5) * 60_000;
  db.prepare(
    'INSERT INTO member_codes(code_hash,kind,customer_id,points,expires_at) VALUES(?,?,?,?,?)',
  ).run(codeHash(code), kind, customerId, points, expiresAt);
  return { code, expiresAt: new Date(expiresAt).toISOString(), points };
}

export function createMemberLinkCode(db: Db, customerId: unknown) {
  if (typeof customerId !== 'string' || customerId.length > 120 || !customerId.trim())
    return fail('invalid_input', 400);
  return db
    .transaction(() => {
      if (
        !activeCustomer(db, customerId) ||
        db.prepare('SELECT 1 FROM member_line_identities WHERE customer_id=?').get(customerId)
      ) {
        return fail('code_unavailable', 409);
      }
      db.prepare(
        "DELETE FROM member_codes WHERE customer_id=? AND kind='link' AND consumed_at IS NULL",
      ).run(customerId);
      const { code, expiresAt } = issueCode(db, 'link', customerId, 0);
      return { code, expiresAt };
    })
    .immediate();
}

export function verifyMemberRedeemCode(db: Db, code: unknown) {
  const digest = codeHash(code);
  return db
    .transaction(() => {
      const row = db
        .prepare(`
      SELECT customer_id, points, expires_at FROM member_codes
      WHERE code_hash=? AND kind='redeem' AND expires_at>? AND consumed_at IS NULL
    `)
        .get(digest, Date.now()) as Code | undefined;
      const customer = row && activeCustomer(db, row.customer_id);
      if (!row || !customer) return fail('code_unavailable', 409);
      if (memberBalance(db, customer.id) < row.points) return fail('insufficient_points', 409);
      db.prepare('UPDATE member_codes SET consumed_at=? WHERE code_hash=?').run(now(), digest);
      return { customerId: customer.id, customerName: customer.name, points: row.points };
    })
    .immediate();
}

type VerifiedLine = { subjectHash: string; name: string };

export async function verifyLineIdToken(
  idToken: string,
  config: MembershipConfig,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<VerifiedLine> {
  if (idToken.length > 6000 || !/^[\w.-]+$/.test(idToken)) return fail('invalid_line_token', 401);
  let response: Response;
  try {
    response = await request('https://api.line.me/oauth2/v2.1/verify', {
      method: 'POST',
      body: new URLSearchParams({ id_token: idToken, client_id: config.channelId }),
      redirect: 'error',
      signal,
    });
  } catch {
    return fail('offline', 503);
  }
  if (response.status >= 500 || response.status === 429) return fail('offline', 503);
  if (!response.ok) return fail('invalid_line_token', 401);
  const result = (await response.json().catch(() => null)) as {
    sub?: unknown;
    aud?: unknown;
    iss?: unknown;
    exp?: unknown;
    name?: unknown;
  } | null;
  if (
    result?.iss !== 'https://access.line.me' ||
    result.aud !== config.channelId ||
    typeof result.sub !== 'string' ||
    !/^U[\da-f]{32}$/i.test(result.sub) ||
    typeof result.exp !== 'number' ||
    result.exp <= Math.floor(Date.now() / 1000)
  ) {
    return fail('invalid_line_token', 401);
  }
  return {
    subjectHash: hash(`line:${config.channelId}:${result.sub}`),
    name: typeof result.name === 'string' ? result.name.slice(0, 100).trim() : '',
  };
}

export function readMember(db: Db, identity: VerifiedLine) {
  const customer = customerBySubject(db, identity.subjectHash);
  return { member: customer ? profile(db, customer) : null };
}

export function enrollMember(
  db: Db,
  identity: VerifiedLine,
  input: { name?: unknown; linkCode?: unknown },
) {
  return db
    .transaction(() => {
      // A previously bound account is never silently relinked (including inactive customers).
      const bound = db
        .prepare('SELECT customer_id FROM member_line_identities WHERE subject_hash=?')
        .get(identity.subjectHash) as { customer_id: string } | undefined;
      if (bound) {
        const customer = activeCustomer(db, bound.customer_id);
        if (!customer || input.linkCode !== undefined) return fail('invalid_link_code', 409);
        return { member: profile(db, customer) };
      }
      let customer: Customer;
      if (input.linkCode !== undefined) {
        const digest = codeHash(input.linkCode, 'invalid_link_code');
        const row = db
          .prepare(`
        SELECT customer_id FROM member_codes
        WHERE code_hash=? AND kind='link' AND expires_at>? AND consumed_at IS NULL
      `)
          .get(digest, Date.now()) as { customer_id: string } | undefined;
        const existing = row && activeCustomer(db, row.customer_id);
        if (
          !existing ||
          db.prepare('SELECT 1 FROM member_line_identities WHERE customer_id=?').get(existing.id)
        ) {
          return fail('invalid_link_code', 409);
        }
        customer = existing;
        db.prepare('UPDATE member_codes SET consumed_at=? WHERE code_hash=?').run(now(), digest);
      } else {
        if (input.name !== undefined && typeof input.name !== 'string')
          return fail('invalid_input', 400);
        const name = (typeof input.name === 'string' ? input.name : identity.name)
          .replace(/[\u0000-\u001f\u007f]/g, '')
          .trim();
        if (!name || name.length > 100) return fail('invalid_input', 400);
        customer = { id: `cust-${randomUUID()}`, name };
        const stamp = now();
        db.prepare('INSERT INTO customers(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(
          customer.id,
          name,
          stamp,
          stamp,
        );
      }
      db.prepare(
        'INSERT INTO member_line_identities(subject_hash,customer_id,linked_at) VALUES(?,?,?)',
      ).run(identity.subjectHash, customer.id, now());
      return { member: profile(db, customer) };
    })
    .immediate();
}

export function createMemberRedeemCode(db: Db, identity: VerifiedLine, points: unknown) {
  if (
    typeof points !== 'number' ||
    !Number.isSafeInteger(points) ||
    points < 1 ||
    points > 1_000_000
  ) {
    return fail('invalid_input', 400);
  }
  return db
    .transaction(() => {
      const customer = customerBySubject(db, identity.subjectHash);
      if (!customer) return fail('not_enrolled', 409);
      if (memberBalance(db, customer.id) < points) return fail('insufficient_points', 409);
      db.prepare(
        "DELETE FROM member_codes WHERE customer_id=? AND kind='redeem' AND consumed_at IS NULL",
      ).run(customer.id);
      return issueCode(db, 'redeem', customer.id, points);
    })
    .immediate();
}

function eligibleBill(db: Db, billId: number): Bill | undefined {
  return db
    .prepare(`
    SELECT b.*, o.customer_id AS order_customer_id,
      CAST(strftime('%s', b.paid_at) AS INTEGER) * 1000 AS paid_ms
    FROM bills b JOIN orders o ON o.id=b.order_id
    WHERE b.id=? AND b.payment_status='paid' AND COALESCE(b.balance, 0)=0 AND b.total>0
      AND o.status NOT IN ('cancelled','voided','refunded')
      AND b.split_group_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM bills sibling WHERE sibling.order_id=b.order_id AND sibling.id<>b.id)
      AND NOT EXISTS (SELECT 1 FROM refunds WHERE bill_id=b.id)
      AND NOT EXISTS (SELECT 1 FROM loyalty_ledger WHERE bill_id=b.id AND type='credit')
  `)
    .get(billId) as Bill | undefined;
}

function tokenFor(config: MembershipConfig, nonce: string): string {
  return createHmac('sha256', Buffer.from(config.secret, 'hex'))
    .update(`receipt-claim-v1:${nonce}`)
    .digest('base64url');
}

function receiptPoints(db: Db, bill: Bill): number {
  const cashback = calculateCashback(
    db,
    bill,
    bill.customer_id ?? bill.order_customer_id ?? 'receipt-guest',
  );
  // Existing settlement excludes the proportion paid using the loyalty wallet.
  let lines: unknown;
  try {
    lines = JSON.parse(bill.payment_details || '[]');
  } catch {
    return 0;
  }
  if (!Array.isArray(lines)) return 0;
  const wallet = lines.reduce(
    (sum: number, row) =>
      sum + (row?.method === 'wallet' ? Math.max(0, Number(row.amount) || 0) : 0),
    0,
  );
  return Math.floor(cashback * (1 - Math.min(1, wallet / bill.total)));
}

export function issueReceiptClaim(db: Db, config: MembershipConfig, billId: number): string | null {
  if (!Number.isSafeInteger(billId) || billId < 1 || !membershipEnabled(db)) return null;
  return db
    .transaction(() => {
      const current = Date.now();
      const old = db.prepare('SELECT * FROM member_receipt_claims WHERE bill_id=?').get(billId) as
        | Claim
        | undefined;
      const nonce = old?.token_nonce ?? randomBytes(32).toString('hex');
      const token = tokenFor(config, nonce);
      const digest = hash(token);
      // Keep the same QR on a reprint (including an already-claimed receipt).
      if (old) {
        if (old.expires_at <= current || old.reversed_at || old.token_hash !== digest) return null;
        if (!old.claimed_at && !eligibleBill(db, billId)) return null;
      } else {
        const bill = eligibleBill(db, billId);
        if (!bill || !bill.paid_ms || bill.paid_ms + 7 * DAY <= current) return null;
        const points = receiptPoints(db, bill);
        if (!Number.isSafeInteger(points) || points <= 0) return null;
        db.prepare(
          'INSERT INTO member_receipt_claims(bill_id,token_hash,token_nonce,expires_at,points_eligible) VALUES(?,?,?,?,?)',
        ).run(billId, digest, nonce, bill.paid_ms + 7 * DAY, points);
      }
      const url = new URL('/', config.publicOrigin);
      url.hash = new URLSearchParams({ claim: token }).toString();
      return url.toString();
    })
    .immediate();
}

export function getOrIssueReceiptClaimUrl(billId: number): string | null {
  const config = membershipConfig();
  if (!config || isDemoMode() || isDatabaseMaintenanceActive()) return null;
  try {
    return issueReceiptClaim(getDatabase(), config, billId);
  } catch {
    return null;
  }
}

export function claimMemberReceipt(db: Db, identity: VerifiedLine, token: unknown) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
    return fail('claim_unavailable', 409);
  return db
    .transaction(() => {
      const customer = customerBySubject(db, identity.subjectHash);
      if (!customer) return fail('not_enrolled', 409);
      const row = db
        .prepare('SELECT * FROM member_receipt_claims WHERE token_hash=?')
        .get(hash(token)) as Claim | undefined;
      if (!row || row.reversed_at || row.expires_at <= Date.now())
        return fail('claim_unavailable', 409);
      if (row.claimed_at) {
        if (row.claimed_customer_id !== customer.id) return fail('claim_unavailable', 409);
        return {
          status: 'already_claimed',
          pointsEarned: row.points_earned,
          points: memberBalance(db, customer.id),
        };
      }
      const bill = eligibleBill(db, row.bill_id);
      if (
        !bill ||
        !membershipEnabled(db) ||
        (bill.customer_id && bill.customer_id !== customer.id) ||
        (bill.order_customer_id && bill.order_customer_id !== customer.id)
      ) {
        return fail('claim_unavailable', 409);
      }
      const stamp = now();
      db.prepare('UPDATE bills SET customer_id=?,updated_at=? WHERE id=?').run(
        customer.id,
        stamp,
        bill.id,
      );
      db.prepare(`
      INSERT INTO loyalty_ledger(customer_id,bill_id,type,amount,description,created_at,updated_at)
      VALUES(?,?,'credit',?,?,?,?)
    `).run(customer.id, bill.id, row.points_eligible, 'Receipt membership cashback', stamp, stamp);
      db.prepare(
        'UPDATE member_receipt_claims SET claimed_customer_id=?,points_earned=?,claimed_at=? WHERE bill_id=?',
      ).run(customer.id, row.points_eligible, stamp, bill.id);
      return {
        status: 'claimed',
        pointsEarned: row.points_eligible,
        points: memberBalance(db, customer.id),
      };
    })
    .immediate();
}

export function reverseReceiptClaimOnRefund(
  db: Db,
  billId: string | number,
  refundedMinor: number,
  paidMinor: number,
  timestamp: string,
): void {
  if (
    !Number.isSafeInteger(refundedMinor) ||
    !Number.isSafeInteger(paidMinor) ||
    refundedMinor <= 0 ||
    paidMinor <= 0
  )
    return;
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='member_receipt_claims' AND type='table'")
      .get()
  )
    return;
  const row = db.prepare('SELECT * FROM member_receipt_claims WHERE bill_id=?').get(billId) as
    | Claim
    | undefined;
  if (!row?.claimed_customer_id || !row.points_earned) return;
  const target = Number(
    (BigInt(row.points_earned) * BigInt(Math.min(refundedMinor, paidMinor))) / BigInt(paidMinor),
  );
  const adjustment = target - row.points_reversed;
  if (adjustment > 0) {
    db.prepare(`
      INSERT INTO loyalty_ledger(customer_id,bill_id,type,amount,description,created_at,updated_at)
      VALUES(?,?,'debit',?,?,?,?)
    `).run(
      row.claimed_customer_id,
      billId,
      adjustment,
      'Receipt cashback reversed after refund',
      timestamp,
      timestamp,
    );
  }
  db.prepare(
    'UPDATE member_receipt_claims SET reversed_at=?,points_reversed=? WHERE bill_id=?',
  ).run(timestamp, Math.max(target, row.points_reversed), billId);
}
