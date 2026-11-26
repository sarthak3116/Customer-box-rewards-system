const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const ADMIN_PASSWORD = 'test-admin-password';

/** A fresh app with its own empty database. Cleaned up when the test ends. */
function makeApp(t, overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-test-'));
  const config = {
    port: 0,
    dataDir,
    baseUrl: 'https://rewards.example.com',
    adminPassword: ADMIN_PASSWORD,
    cookieSecure: false,
    trustProxy: false,
    maxFailedClaimsPerCustomer: 10,
    maxFailedClaimsPerIp: 30,
    ...overrides,
  };
  const db = openDb(path.join(dataDir, 'loyalty.db'));
  const app = createApp({ config, db });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { app, db, config };
}

async function adminAgent(app) {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: ADMIN_PASSWORD }).expect(200);
  return agent;
}

let n = 0;
async function customerAgent(app, name = 'Customer') {
  const agent = request.agent(app);
  const email = `customer${++n}@example.com`;
  await agent.post('/api/signup').send({ email, name, password: 'password123' }).expect(201);
  agent.email = email;
  return agent;
}

/** Creates a product worth `points` and a batch of `quantity` codes. Returns the plain codes. */
async function makeCodes(admin, { points = 10, quantity = 5, sku = `SKU-${++n}` } = {}) {
  const product = await admin.post('/api/admin/products').send({ name: `Product ${sku}`, sku, points }).expect(201);
  const batch = await admin
    .post('/api/admin/batches')
    .send({ productId: product.body.id, quantity })
    .expect(201);
  return { productId: product.body.id, batchId: batch.body.batchId, codes: batch.body.codes.map((c) => c.code), body: batch.body };
}

async function addReward(admin, { pointsCost = 10, stock = null, name = 'Tote bag' } = {}) {
  const res = await admin.post('/api/admin/rewards').send({ name, pointsCost, stock }).expect(201);
  return res.body.id;
}

async function balance(agent) {
  return (await agent.get('/api/me').expect(200)).body.balance;
}

module.exports = { makeApp, adminAgent, customerAgent, makeCodes, addReward, balance, ADMIN_PASSWORD };
