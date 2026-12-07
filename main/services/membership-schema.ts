import type Database from 'better-sqlite3';

export function createMembershipSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_line_identities (
      subject_hash TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
      linked_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_receipt_claims (
      bill_id INTEGER PRIMARY KEY REFERENCES bills(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      token_nonce TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      points_eligible INTEGER NOT NULL CHECK (points_eligible > 0),
      claimed_customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
      points_earned INTEGER NOT NULL DEFAULT 0,
      points_reversed INTEGER NOT NULL DEFAULT 0,
      claimed_at TEXT,
      reversed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS member_codes (
      code_hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('link','redeem')),
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      points INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      consumed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_member_codes_expiry ON member_codes(expires_at);
  `);
}
