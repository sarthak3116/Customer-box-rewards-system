const { DatabaseSync } = require('node:sqlite');

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS customers (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    email          TEXT NOT NULL UNIQUE,
    name           TEXT NOT NULL,
    password_hash  TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    created_at     TEXT NOT NULL DEFAULT ${NOW}
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash   TEXT PRIMARY KEY,               -- SHA-256 of the cookie value
    customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,  -- NULL for the admin
    is_admin     INTEGER NOT NULL DEFAULT 0,
    expires_at   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    sku         TEXT NOT NULL UNIQUE,
    points      INTEGER NOT NULL CHECK (points > 0),
    created_at  TEXT NOT NULL DEFAULT ${NOW}
  );

  -- One print run of codes for one product.
  CREATE TABLE IF NOT EXISTS batches (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id  INTEGER NOT NULL REFERENCES products(id),
    quantity    INTEGER NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
    created_at  TEXT NOT NULL DEFAULT ${NOW},
    voided_at   TEXT
  );

  -- Only a hash of each code is kept, so a copy of the database cannot be used to claim points.
  CREATE TABLE IF NOT EXISTS codes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code_hash   TEXT NOT NULL UNIQUE,
    batch_id    INTEGER NOT NULL REFERENCES batches(id),
    claimed_by  INTEGER REFERENCES customers(id),
    claimed_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_codes_batch ON codes(batch_id);

  CREATE TABLE IF NOT EXISTS rewards (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    points_cost  INTEGER NOT NULL CHECK (points_cost > 0),
    stock        INTEGER CHECK (stock IS NULL OR stock >= 0),  -- NULL means unlimited
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL DEFAULT ${NOW}
  );

  CREATE TABLE IF NOT EXISTS redemptions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id  INTEGER NOT NULL REFERENCES customers(id),
    reward_id    INTEGER NOT NULL REFERENCES rewards(id),
    points       INTEGER NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fulfilled', 'rejected')),
    admin_note   TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT ${NOW},
    decided_at   TEXT
  );

  -- Append-only record of every points change. A balance is the sum of its rows.
  CREATE TABLE IF NOT EXISTS ledger (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id    INTEGER NOT NULL REFERENCES customers(id),
    points         INTEGER NOT NULL,
    kind           TEXT NOT NULL CHECK (kind IN ('claim', 'redeem', 'refund', 'adjust')),
    code_id        INTEGER REFERENCES codes(id),
    redemption_id  INTEGER REFERENCES redemptions(id),
    note           TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_ledger_customer ON ledger(customer_id);

  -- Every claim attempt, successful or not: used for rate limiting and fraud monitoring.
  CREATE TABLE IF NOT EXISTS claim_attempts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id  INTEGER NOT NULL REFERENCES customers(id),
    ip           TEXT NOT NULL,
    outcome      TEXT NOT NULL CHECK (outcome IN ('ok', 'invalid', 'already_claimed', 'void', 'rate_limited')),
    code_hint    TEXT NOT NULL DEFAULT '',     -- last 4 characters typed, for support
    created_at   TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_attempts_customer ON claim_attempts(customer_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_attempts_ip ON claim_attempts(ip, created_at);
`;

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);

  /**
   * Runs fn inside a transaction. node:sqlite is synchronous and Node runs
   * JavaScript on one thread, so no other request can run between BEGIN and COMMIT.
   */
  db.tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  return db;
}

module.exports = { openDb };
