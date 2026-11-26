const { generateCode, normalizeCode, hashCode } = require('./codes');

class LoyaltyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const now = () => new Date().toISOString();
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();

function balanceOf(db, customerId) {
  return db.prepare('SELECT COALESCE(SUM(points), 0) AS b FROM ledger WHERE customer_id = ?').get(customerId).b;
}

function requireActiveCustomer(db, customerId) {
  const c = db.prepare('SELECT id, status FROM customers WHERE id = ?').get(customerId);
  if (!c) throw new LoyaltyError(404, 'Customer not found.');
  if (c.status !== 'active') {
    throw new LoyaltyError(403, 'Your account is suspended. Please contact customer support.');
  }
  return c;
}

// ---- Claiming a code ----------------------------------------------------------------

/**
 * Turns a code from inside a box into points. Every attempt is recorded, and
 * customers or IP addresses with too many failed attempts in the last hour are
 * blocked, so codes cannot be guessed by trial and error.
 */
function claimCode(db, { customerId, rawCode, ip, maxFailedPerCustomer, maxFailedPerIp }) {
  requireActiveCustomer(db, customerId);

  const code = normalizeCode(rawCode);
  const hint = String(code || rawCode || '').replace(/[^0-9A-Za-z]/g, '').slice(-4).toUpperCase();
  const record = (outcome) =>
    db
      .prepare('INSERT INTO claim_attempts (customer_id, ip, outcome, code_hint) VALUES (?, ?, ?, ?)')
      .run(customerId, ip, outcome, hint);

  const since = hoursAgo(1);
  const failedByCustomer = db
    .prepare("SELECT COUNT(*) AS n FROM claim_attempts WHERE customer_id = ? AND outcome <> 'ok' AND created_at > ?")
    .get(customerId, since).n;
  const failedByIp = db
    .prepare("SELECT COUNT(*) AS n FROM claim_attempts WHERE ip = ? AND outcome <> 'ok' AND created_at > ?")
    .get(ip, since).n;
  if (failedByCustomer >= maxFailedPerCustomer || failedByIp >= maxFailedPerIp) {
    record('rate_limited');
    throw new LoyaltyError(429, 'Too many unsuccessful attempts. Please wait an hour and try again.');
  }

  const row =
    code &&
    db
      .prepare(
        `SELECT c.id, c.claimed_by, b.status AS batch_status, p.points, p.name AS product
         FROM codes c JOIN batches b ON b.id = c.batch_id JOIN products p ON p.id = b.product_id
         WHERE c.code_hash = ?`
      )
      .get(hashCode(code));

  if (!row) {
    record('invalid');
    throw new LoyaltyError(404, 'That code is not valid. Please check it and try again.');
  }
  if (row.batch_status !== 'active') {
    record('void');
    throw new LoyaltyError(410, 'That code has been withdrawn. Please contact customer support.');
  }

  const claimed = db.tx(() => {
    // The "claimed_by IS NULL" condition makes the claim atomic: only one customer can ever win.
    const { changes } = db
      .prepare('UPDATE codes SET claimed_by = ?, claimed_at = ? WHERE id = ? AND claimed_by IS NULL')
      .run(customerId, now(), row.id);
    if (changes === 0) return false;
    db.prepare("INSERT INTO ledger (customer_id, points, kind, code_id, note) VALUES (?, ?, 'claim', ?, ?)").run(
      customerId,
      row.points,
      row.id,
      row.product
    );
    record('ok');
    return true;
  });

  if (!claimed) {
    record('already_claimed');
    throw new LoyaltyError(409, 'That code has already been used. Each code can only be claimed once.');
  }
  return { points: row.points, product: row.product, balance: balanceOf(db, customerId) };
}

// ---- Rewards and redemptions -------------------------------------------------------------

function redeemReward(db, { customerId, rewardId }) {
  return db.tx(() => {
    requireActiveCustomer(db, customerId);
    const reward = db.prepare('SELECT * FROM rewards WHERE id = ? AND active = 1').get(rewardId);
    if (!reward) throw new LoyaltyError(404, 'That reward is not available.');
    if (reward.stock !== null && reward.stock < 1) throw new LoyaltyError(409, 'That reward is out of stock.');
    const balance = balanceOf(db, customerId);
    if (balance < reward.points_cost) {
      throw new LoyaltyError(400, `You need ${reward.points_cost} points for this reward. You have ${balance}.`);
    }

    const { lastInsertRowid } = db
      .prepare('INSERT INTO redemptions (customer_id, reward_id, points) VALUES (?, ?, ?)')
      .run(customerId, reward.id, reward.points_cost);
    const redemptionId = Number(lastInsertRowid);
    db.prepare(
      "INSERT INTO ledger (customer_id, points, kind, redemption_id, note) VALUES (?, ?, 'redeem', ?, ?)"
    ).run(customerId, -reward.points_cost, redemptionId, reward.name);
    if (reward.stock !== null) db.prepare('UPDATE rewards SET stock = stock - 1 WHERE id = ?').run(reward.id);

    return { redemptionId, reward: reward.name, balance: balance - reward.points_cost };
  });
}

/** The owner marks a pending redemption as sent, or rejects it and refunds the points and stock. */
function decideRedemption(db, { redemptionId, decision, note = '' }) {
  if (!['fulfilled', 'rejected'].includes(decision)) throw new LoyaltyError(400, 'Unknown decision.');
  return db.tx(() => {
    const r = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(redemptionId);
    if (!r) throw new LoyaltyError(404, 'Redemption not found.');
    if (r.status !== 'pending') throw new LoyaltyError(409, `This redemption is already ${r.status}.`);

    db.prepare('UPDATE redemptions SET status = ?, admin_note = ?, decided_at = ? WHERE id = ?').run(
      decision,
      note,
      now(),
      r.id
    );
    if (decision === 'rejected') {
      db.prepare(
        "INSERT INTO ledger (customer_id, points, kind, redemption_id, note) VALUES (?, ?, 'refund', ?, ?)"
      ).run(r.customer_id, r.points, r.id, note || 'Redemption rejected');
      db.prepare('UPDATE rewards SET stock = stock + 1 WHERE id = ? AND stock IS NOT NULL').run(r.reward_id);
    }
    return { id: r.id, status: decision };
  });
}

/** A manual correction by the owner, for example to compensate a customer. Cannot take a balance below zero. */
function adjustPoints(db, { customerId, points, note }) {
  if (!Number.isInteger(points) || points === 0) throw new LoyaltyError(400, 'Points must be a non-zero whole number.');
  if (!note) throw new LoyaltyError(400, 'A reason is required for manual adjustments.');
  return db.tx(() => {
    if (!db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId)) {
      throw new LoyaltyError(404, 'Customer not found.');
    }
    const balance = balanceOf(db, customerId);
    if (balance + points < 0) throw new LoyaltyError(400, `The balance is only ${balance} points.`);
    db.prepare("INSERT INTO ledger (customer_id, points, kind, note) VALUES (?, ?, 'adjust', ?)").run(
      customerId,
      points,
      note
    );
    return { balance: balance + points };
  });
}

// ---- Codes for the factory -------------------------------------------------------------------

const MAX_BATCH = 10_000;

/**
 * Creates a batch of codes for one product. The plain codes are returned only
 * here, once, for printing; the database keeps only their hashes.
 */
function createBatch(db, { productId, quantity, note = '' }) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BATCH) {
    throw new LoyaltyError(400, `Quantity must be between 1 and ${MAX_BATCH}.`);
  }
  const product = db.prepare('SELECT id, name, sku FROM products WHERE id = ?').get(productId);
  if (!product) throw new LoyaltyError(404, 'Product not found.');

  return db.tx(() => {
    const { lastInsertRowid } = db
      .prepare('INSERT INTO batches (product_id, quantity, note) VALUES (?, ?, ?)')
      .run(product.id, quantity, note);
    const batchId = Number(lastInsertRowid);
    const insert = db.prepare('INSERT INTO codes (code_hash, batch_id) VALUES (?, ?)');
    const codes = new Set();
    while (codes.size < quantity) codes.add(generateCode());
    for (const c of codes) insert.run(hashCode(c), batchId);
    return { batchId, product, codes: [...codes] };
  });
}

/** Withdraws every unclaimed code in a batch, for example if the codes leaked. Points already claimed stay. */
function voidBatch(db, batchId) {
  const { changes } = db
    .prepare("UPDATE batches SET status = 'void', voided_at = ? WHERE id = ? AND status = 'active'")
    .run(now(), batchId);
  if (changes === 0) throw new LoyaltyError(404, 'Active batch not found.');
}

// ---- Monitoring ------------------------------------------------------------------------------------

function dashboard(db) {
  const one = (sql, ...args) => db.prepare(sql).get(...args).n;
  const since = hoursAgo(24);
  const codesIssued = one('SELECT COUNT(*) AS n FROM codes');
  const codesClaimed = one('SELECT COUNT(*) AS n FROM codes WHERE claimed_by IS NOT NULL');
  return {
    customers: one('SELECT COUNT(*) AS n FROM customers'),
    codesIssued,
    codesClaimed,
    claimRate: codesIssued ? codesClaimed / codesIssued : 0,
    pointsIssued: one("SELECT COALESCE(SUM(points), 0) AS n FROM ledger WHERE kind IN ('claim', 'adjust') AND points > 0"),
    pointsSpent: -one("SELECT COALESCE(SUM(points), 0) AS n FROM ledger WHERE kind IN ('redeem', 'refund')"),
    pointsOutstanding: one('SELECT COALESCE(SUM(points), 0) AS n FROM ledger'),
    pendingRedemptions: one("SELECT COUNT(*) AS n FROM redemptions WHERE status = 'pending'"),
    claims24h: one("SELECT COUNT(*) AS n FROM claim_attempts WHERE outcome = 'ok' AND created_at > ?", since),
    failedClaims24h: one("SELECT COUNT(*) AS n FROM claim_attempts WHERE outcome <> 'ok' AND created_at > ?", since),
  };
}

function listCustomers(db) {
  return db
    .prepare(
      `SELECT c.id, c.email, c.name, c.status, c.created_at,
         (SELECT COALESCE(SUM(points), 0) FROM ledger l WHERE l.customer_id = c.id) AS balance,
         (SELECT COUNT(*) FROM codes k WHERE k.claimed_by = c.id) AS codes_claimed,
         (SELECT COUNT(*) FROM claim_attempts a
            WHERE a.customer_id = c.id AND a.outcome <> 'ok' AND a.created_at > ?) AS failed_24h
       FROM customers c ORDER BY failed_24h DESC, c.created_at DESC`
    )
    .all(hoursAgo(24));
}

function listBatches(db) {
  return db
    .prepare(
      `SELECT b.id, b.quantity, b.note, b.status, b.created_at, b.voided_at, p.name AS product, p.sku, p.points,
         (SELECT COUNT(*) FROM codes c WHERE c.batch_id = b.id AND c.claimed_by IS NOT NULL) AS claimed
       FROM batches b JOIN products p ON p.id = b.product_id ORDER BY b.id DESC`
    )
    .all();
}

function listRedemptions(db, status) {
  const where = status ? 'WHERE r.status = ?' : '';
  return db
    .prepare(
      `SELECT r.id, r.points, r.status, r.admin_note, r.created_at, r.decided_at,
         c.id AS customer_id, c.email, c.name AS customer, w.name AS reward
       FROM redemptions r JOIN customers c ON c.id = r.customer_id JOIN rewards w ON w.id = r.reward_id
       ${where} ORDER BY r.status = 'pending' DESC, r.id DESC LIMIT 200`
    )
    .all(...(status ? [status] : []));
}

function recentFailedAttempts(db) {
  return db
    .prepare(
      `SELECT a.id, a.outcome, a.code_hint, a.ip, a.created_at, c.id AS customer_id, c.email
       FROM claim_attempts a JOIN customers c ON c.id = a.customer_id
       WHERE a.outcome <> 'ok' ORDER BY a.id DESC LIMIT 100`
    )
    .all();
}

module.exports = {
  LoyaltyError,
  balanceOf,
  claimCode,
  redeemReward,
  decideRedemption,
  adjustPoints,
  createBatch,
  voidBatch,
  dashboard,
  listCustomers,
  listBatches,
  listRedemptions,
  recentFailedAttempts,
  MAX_BATCH,
};
