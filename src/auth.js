const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const KEY_LENGTH = 32;

const CUSTOMER_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
const COOKIE = 'sid';

// ---- Passwords ----------------------------------------------------------------

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [, saltHex, keyHex] = stored.split('$');
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), KEY_LENGTH);
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, 'hex'));
}

// Used when the email is unknown, so a failed login takes the same time either way
// and does not reveal which emails have accounts.
const DUMMY_HASH = `scrypt$${'0'.repeat(32)}$${'0'.repeat(64)}`;

function sameSecret(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// ---- Sessions ---------------------------------------------------------------------

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createSession(db, { customerId = null, isAdmin = false }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const ttl = isAdmin ? ADMIN_SESSION_MS : CUSTOMER_SESSION_MS;
  db.prepare('INSERT INTO sessions (token_hash, customer_id, is_admin, expires_at) VALUES (?, ?, ?, ?)').run(
    sha256(token),
    customerId,
    isAdmin ? 1 : 0,
    new Date(Date.now() + ttl).toISOString()
  );
  return { token, maxAgeSeconds: Math.floor(ttl / 1000) };
}

function findSession(db, token) {
  if (!token) return null;
  const row = db
    .prepare('SELECT customer_id, is_admin, expires_at FROM sessions WHERE token_hash = ?')
    .get(sha256(token));
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    deleteSession(db, token);
    return null;
  }
  return { customerId: row.customer_id, isAdmin: row.is_admin === 1 };
}

function deleteSession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

function readSessionCookie(req) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function sessionCookie(token, maxAgeSeconds, secure) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// ---- Login rate limiting -----------------------------------------------------------

/** Counts failed logins per key in memory; blocks a key after `max` failures within `windowMs`. */
class LoginLimiter {
  constructor({ max = 10, windowMs = 15 * 60 * 1000 } = {}) {
    this.max = max;
    this.windowMs = windowMs;
    this.failures = new Map();
  }

  recent(key) {
    const cutoff = Date.now() - this.windowMs;
    const list = (this.failures.get(key) || []).filter((t) => t > cutoff);
    if (list.length) this.failures.set(key, list);
    else this.failures.delete(key);
    return list;
  }

  isBlocked(key) {
    return this.recent(key).length >= this.max;
  }

  fail(key) {
    this.failures.set(key, [...this.recent(key), Date.now()]);
  }

  reset(key) {
    this.failures.delete(key);
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
  DUMMY_HASH,
  sameSecret,
  createSession,
  findSession,
  deleteSession,
  readSessionCookie,
  sessionCookie,
  LoginLimiter,
};
