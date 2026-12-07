import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createMembershipSchema } from '../main/services/membership-schema';
import Module from 'node:module';

const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
const load = loader._load;
loader._load = (...args: unknown[]) =>
  args[0] === 'electron' ? require('./_electron-stub.cjs') : load.apply(Module, args);

const { createMembershipApp } =
  require('../main/services/membership-listener') as typeof import('../main/services/membership-listener');
const {
  claimMemberReceipt,
  createMemberLinkCode,
  createMemberRedeemCode,
  enrollMember,
  issueReceiptClaim,
  memberBalance,
  MembershipError,
  readMember,
  reverseReceiptClaimOnRefund,
  verifyLineIdToken,
  verifyMemberRedeemCode,
} = require('../main/services/membership') as typeof import('../main/services/membership');
import type { MembershipConfig } from '../main/services/membership';

const config: MembershipConfig = {
  publicOrigin: 'https://member.example.test',
  channelId: '1234567890',
  secret: '01'.repeat(32),
};
const ann = { subjectHash: 'subject-a', name: 'Ann' };
const ben = { subjectHash: 'subject-b', name: 'Ben' };
const options = { signal: new AbortController().signal };
const reason = (code: string) => (error: unknown) =>
  error instanceof MembershipError && error.code === code;

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO settings VALUES ('loyalty_enabled','true'),('global_cashback_percent','10');
    CREATE TABLE customers(id TEXT PRIMARY KEY,name TEXT, is_active INTEGER DEFAULT 1,created_at TEXT,updated_at TEXT);
    CREATE TABLE orders(id INTEGER PRIMARY KEY,customer_id TEXT,status TEXT,subtotal REAL,discount_amount REAL);
    CREATE TABLE bills(id INTEGER PRIMARY KEY, order_id INTEGER, customer_id TEXT, payment_status TEXT,
      balance REAL,total REAL,payment_details TEXT,paid_at TEXT,updated_at TEXT,subtotal REAL,split_group_id TEXT);
    CREATE TABLE refunds(bill_id INTEGER);
    CREATE TABLE loyalty_ledger(customer_id TEXT,bill_id INTEGER,type TEXT,amount REAL,description TEXT,
      expires_at TEXT,created_at TEXT,updated_at TEXT);
    CREATE TABLE order_items(order_id INTEGER,subtotal REAL,product_id INTEGER,status TEXT);
    CREATE TABLE products(id INTEGER PRIMARY KEY,cb_percent REAL);
    INSERT INTO products VALUES (1,NULL);
    INSERT INTO orders VALUES (1,NULL,'completed',100,0),(2,NULL,'completed',100,0),(3,NULL,'cancelled',100,0),
      (4,NULL,'completed',100,0);
    INSERT INTO bills VALUES
      (1,1,NULL,'paid',0,100,'[]',CURRENT_TIMESTAMP,NULL,100,NULL),
      (2,2,NULL,'unpaid',100,100,'[]',CURRENT_TIMESTAMP,NULL,100,NULL),
      (3,3,NULL,'paid',0,100,'[]',CURRENT_TIMESTAMP,NULL,100,NULL),
      (4,4,NULL,'paid',0,100,'[]',CURRENT_TIMESTAMP,NULL,100,NULL);
    INSERT INTO order_items VALUES (1,100,1,'completed'),(2,100,1,'completed'),(3,100,1,'completed'),(4,100,1,'completed');
    INSERT INTO customers(id,name) VALUES ('legacy','Existing');
    INSERT INTO loyalty_ledger(customer_id,type,amount) VALUES ('legacy','credit',12.5);
  `);
  createMembershipSchema(db);
  return db;
}
function token(url: string | null): string {
  assert.ok(url);
  const parsed = new URL(url);
  assert.equal(parsed.search, '');
  const claim = new URLSearchParams(parsed.hash.slice(1)).get('claim');
  assert.ok(claim);
  return claim;
}

test('an issued claim renders for browser and both thermal widths', async () => {
  const { receiptClaimPng, receiptClaimRasterBlock } =
    require('../main/printers/receipt-claim') as typeof import('../main/printers/receipt-claim');
  const db = setup();
  try {
    const url = issueReceiptClaim(db, config, 1);
    assert.match(token(url), /^[A-Za-z0-9_-]{43}$/);
    assert.match((await receiptClaimPng(url)) ?? '', /^data:image\/png;base64,/);
    for (const width of [384, 576]) {
      const raster = receiptClaimRasterBlock(url, width);
      assert.ok(raster && raster.length > 30);
    }
    assert.equal(issueReceiptClaim(db, config, 1), url);
  } finally {
    db.close();
  }
});

test('receipt claim is private, repeat-safe, transactional, and follows refunds', () => {
  const db = setup();
  try {
    assert.equal(issueReceiptClaim(db, config, 2), null);
    assert.equal(issueReceiptClaim(db, config, 3), null);
    db.exec("UPDATE bills SET split_group_id='split-test' WHERE id=1");
    assert.equal(issueReceiptClaim(db, config, 1), null);
    db.exec('UPDATE bills SET split_group_id=NULL WHERE id=1');
    db.exec("INSERT INTO bills VALUES (5,1,NULL,'paid',0,10,'[]',CURRENT_TIMESTAMP,NULL,10,NULL)");
    assert.equal(issueReceiptClaim(db, config, 1), null);
    assert.equal(issueReceiptClaim(db, config, 5), null);
    db.exec('DELETE FROM bills WHERE id=5');
    const url = issueReceiptClaim(db, config, 1);
    assert.equal(issueReceiptClaim(db, config, 1), url);
    const claim = token(url);
    assert.equal(
      db.prepare('SELECT token_hash FROM member_receipt_claims').get()?.token_hash === claim,
      false,
    );
    assert.throws(() => claimMemberReceipt(db, ann, claim), reason('not_enrolled'));
    enrollMember(db, ann, {});
    enrollMember(db, ben, {});
    const award = claimMemberReceipt(db, ann, claim);
    assert.deepEqual(award, { status: 'claimed', pointsEarned: 10, points: 10 });
    assert.deepEqual(claimMemberReceipt(db, ann, claim), {
      status: 'already_claimed',
      pointsEarned: 10,
      points: 10,
    });
    assert.throws(() => claimMemberReceipt(db, ben, claim), reason('claim_unavailable'));
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM loyalty_ledger WHERE type='credit' AND bill_id=1").get()
        ?.n,
      1,
    );
    assert.equal(issueReceiptClaim(db, config, 1), url);
    reverseReceiptClaimOnRefund(db, 1, 5000, 10000, '2026-01-01');
    reverseReceiptClaimOnRefund(db, 1, 5000, 10000, '2026-01-01');
    assert.deepEqual(readMember(db, ann), { member: { name: 'Ann', points: 5 } });
    reverseReceiptClaimOnRefund(db, 1, 10000, 10000, '2026-01-01');
    assert.deepEqual(readMember(db, ann), { member: { name: 'Ann', points: 0 } });
    assert.throws(() => claimMemberReceipt(db, ann, claim), reason('claim_unavailable'));

    db.exec("UPDATE bills SET paid_at=datetime('now','-8 days') WHERE id=4");
    assert.equal(issueReceiptClaim(db, config, 4), null);
    db.exec('UPDATE bills SET paid_at=CURRENT_TIMESTAMP WHERE id=4');
    db.exec(
      "INSERT INTO loyalty_ledger (customer_id,bill_id,type,amount) VALUES ('legacy',4,'credit',1)",
    );
    assert.equal(issueReceiptClaim(db, config, 4), null);
    db.exec('DELETE FROM loyalty_ledger WHERE bill_id=4');
    const refunded = token(issueReceiptClaim(db, config, 4));
    const expiry = db
      .prepare('SELECT expires_at FROM member_receipt_claims WHERE bill_id=4')
      .get() as { expires_at: number };
    db.exec('UPDATE member_receipt_claims SET expires_at=1 WHERE bill_id=4');
    assert.throws(() => claimMemberReceipt(db, ben, refunded), reason('claim_unavailable'));
    db.prepare('UPDATE member_receipt_claims SET expires_at=? WHERE bill_id=4').run(
      expiry.expires_at,
    );
    db.prepare('INSERT INTO refunds VALUES (4)').run();
    assert.throws(() => claimMemberReceipt(db, ben, refunded), reason('claim_unavailable'));
  } finally {
    db.close();
  }
});

test('staff link code preserves existing balance; redeem verification never debits it', () => {
  const db = setup();
  try {
    const link = createMemberLinkCode(db, 'legacy');
    assert.deepEqual(enrollMember(db, ann, { linkCode: link.code }), {
      member: { name: 'Existing', points: 12.5 },
    });
    assert.throws(
      () => enrollMember(db, ben, { linkCode: link.code }),
      reason('invalid_link_code'),
    );
    assert.throws(() => createMemberLinkCode(db, 'legacy'), reason('code_unavailable'));
    assert.throws(() => createMemberRedeemCode(db, ann, 13), reason('insufficient_points'));
    const redeem = createMemberRedeemCode(db, ann, 12);
    assert.deepEqual(verifyMemberRedeemCode(db, redeem.code), {
      customerId: 'legacy',
      customerName: 'Existing',
      points: 12,
    });
    assert.throws(() => verifyMemberRedeemCode(db, redeem.code), reason('code_unavailable'));
    assert.equal(memberBalance(db, 'legacy'), 12.5);
  } finally {
    db.close();
  }
});

test('LINE verification validates audience, issuer, expiry, and never returns raw LINE ID', async () => {
  const profile = {
    aud: config.channelId,
    iss: 'https://access.line.me',
    sub: 'U0123456789abcdef0123456789abcdef',
    exp: Math.floor(Date.now() / 1000) + 65,
    name: 'Member',
  };
  const accepted = await verifyLineIdToken(
    'test.token',
    config,
    options.signal,
    async (url, opts) => {
      assert.equal(url, 'https://api.line.me/oauth2/v2.1/verify');
      assert.equal(opts?.method, 'POST');
      assert.equal(String(opts?.body), `id_token=test.token&client_id=${config.channelId}`);
      return Response.json(profile);
    },
  );
  assert.equal(accepted.name, 'Member');
  assert.match(accepted.subjectHash, /^[a-f0-9]{64}$/);
  for (const change of [{ aud: 'other' }, { iss: 'other' }, { exp: 1 }, { sub: 'invalid' }]) {
    await assert.rejects(
      verifyLineIdToken('test.token', config, options.signal, async () =>
        Response.json({ ...profile, ...change }),
      ),
      reason('invalid_line_token'),
    );
  }
});

test('public listener rejects POS/admin paths, requires auth, and reports offline honestly', async () => {
  const db = setup();
  const dir = mkdtempSync(path.join(tmpdir(), 'flo-member-web-'));
  writeFileSync(path.join(dir, 'index.html'), '<h1>Member</h1>');
  writeFileSync(path.join(dir, 'app.mjs'), 'export {};');
  writeFileSync(path.join(dir, 'secret.txt'), 'not public');
  let offline = false;
  let validations = 0;
  const server = createMembershipApp(config, dir, {
    database: () => db,
    offline: () => offline,
    maintenance: () => false,
    verify: async () => {
      validations++;
      return ann;
    },
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;
    for (const route of [
      '/api/health',
      '/api/membership/link-codes',
      '/.env',
      '/secret.txt',
      '/v1/other',
    ]) {
      assert.equal((await fetch(base + route)).status, 404);
    }
    assert.equal((await fetch(base + '/')).status, 200);
    assert.match((await fetch(base + '/app.mjs')).headers.get('content-type') ?? '', /javascript/);
    const hdr = { authorization: 'Bearer test.token' };
    assert.equal((await fetch(base + '/v1/membership/me')).status, 401);
    const me = await fetch(base + '/v1/membership/me', { headers: hdr });
    assert.equal(me.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await me.json(), { member: null });
    assert.equal(validations, 1);
    const enroll = {
      method: 'POST',
      body: JSON.stringify({ name: 'Ann' }),
      headers: { ...hdr, origin: config.publicOrigin, 'content-type': 'application/json' },
    };
    assert.equal((await fetch(base + '/v1/membership/enroll', enroll)).status, 200);
    const paidReceipt = token(issueReceiptClaim(db, config, 1));
    const claimRequest = { ...enroll, body: JSON.stringify({ token: paidReceipt }) };
    const duplicates = await Promise.all([
      fetch(base + '/v1/membership/claims', claimRequest),
      fetch(base + '/v1/membership/claims', claimRequest),
    ]);
    assert.deepEqual(
      (await Promise.all(duplicates.map((response) => response.json())))
        .map((data) => data.status)
        .sort(),
      ['already_claimed', 'claimed'],
    );
    assert.equal(
      memberBalance(db, db.prepare('SELECT id FROM customers WHERE name=?').get('Ann').id),
      10,
    );

    const rejected = await fetch(base + '/v1/membership/enroll', {
      ...enroll,
      headers: {
        ...enroll.headers,
        origin: 'https://not-member.example.test',
      },
    });
    assert.equal(rejected.status, 403);
    offline = true;
    const disconnected = await fetch(base + '/v1/membership/me', { headers: hdr });
    assert.equal(disconnected.status, 503);
    assert.deepEqual(await disconnected.json(), { error: 'offline' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
