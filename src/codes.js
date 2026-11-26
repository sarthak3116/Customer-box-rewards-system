const crypto = require('node:crypto');

// Crockford base32: no I, L, O or U, so printed codes are hard to misread.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 12; // 12 x 5 bits = 60 bits of randomness

/** Returns a code like "7KQX-2M9P-H4TR". */
function generateCode() {
  let s = '';
  for (let i = 0; i < LENGTH; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return format(s);
}

function format(s) {
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** Accepts lower case, spaces and missing dashes, and maps easily confused letters. Returns null if invalid. */
function normalizeCode(input) {
  if (typeof input !== 'string') return null;
  const s = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (s.length !== LENGTH || ![...s].every((c) => ALPHABET.includes(c))) return null;
  return format(s);
}

function hashCode(normalizedCode) {
  return crypto.createHash('sha256').update(normalizedCode).digest('hex');
}

module.exports = { generateCode, normalizeCode, hashCode };
