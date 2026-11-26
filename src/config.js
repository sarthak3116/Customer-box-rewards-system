const path = require('node:path');
const crypto = require('node:crypto');

function int(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max} (got "${raw}")`);
  }
  return n;
}

function loadConfig() {
  let adminPassword = process.env.ADMIN_PASSWORD || '';
  let adminPasswordGenerated = false;
  if (!adminPassword) {
    adminPassword = crypto.randomBytes(12).toString('base64url');
    adminPasswordGenerated = true;
  }
  if (adminPassword.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters');

  return {
    port: int('PORT', 3000, 1, 65535),
    dataDir: path.resolve(process.env.DATA_DIR || './data'),
    baseUrl: (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, ''),
    adminPassword,
    adminPasswordGenerated,
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    trustProxy: process.env.TRUST_PROXY === 'true',
    maxFailedClaimsPerCustomer: int('MAX_FAILED_CLAIMS_PER_CUSTOMER', 10, 1, 1000),
    maxFailedClaimsPerIp: int('MAX_FAILED_CLAIMS_PER_IP', 30, 1, 10000),
  };
}

module.exports = { loadConfig };
