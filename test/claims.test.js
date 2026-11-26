const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, adminAgent, customerAgent, makeCodes, balance } = require('./helpers');

test('a valid code adds the product points once', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin, { points: 25 });
  const alice = await customerAgent(app);

  const res = await alice.post('/api/claim').send({ code: codes[0] }).expect(200);
  assert.equal(res.body.points, 25);
  assert.equal(res.body.balance, 25);
  assert.equal(await balance(alice), 25);
});

test('codes are accepted as typed by a person (lower case, spaces, no dashes)', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin);
  const alice = await customerAgent(app);
  const sloppy = codes[0].toLowerCase().replace(/-/g, ' ');
  await alice.post('/api/claim').send({ code: sloppy }).expect(200);
});

test('a code cannot be reused by the same or another customer', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin, { points: 10 });
  const alice = await customerAgent(app);
  const bob = await customerAgent(app);

  await alice.post('/api/claim').send({ code: codes[0] }).expect(200);
  const again = await alice.post('/api/claim').send({ code: codes[0] }).expect(409);
  assert.match(again.body.error, /already been used/);
  await bob.post('/api/claim').send({ code: codes[0].toLowerCase() }).expect(409);

  assert.equal(await balance(alice), 10);
  assert.equal(await balance(bob), 0);
});

test('when several customers claim the same code at once, exactly one gets the points', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin, { points: 10 });
  const customers = await Promise.all(Array.from({ length: 6 }, () => customerAgent(app)));

  const results = await Promise.all(customers.map((c) => c.post('/api/claim').send({ code: codes[0] })));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409, 409, 409, 409, 409]);
  const balances = await Promise.all(customers.map(balance));
  assert.equal(balances.reduce((a, b) => a + b, 0), 10, 'points issued exactly once');
});

test('unknown and malformed codes are rejected', async (t) => {
  const { app } = makeApp(t);
  const alice = await customerAgent(app);
  for (const code of ['ZZZZ-ZZZZ-ZZZZ', 'hello', '', undefined]) {
    const res = await alice.post('/api/claim').send({ code }).expect(404);
    assert.match(res.body.error, /not valid/);
  }
  assert.equal(await balance(alice), 0);
});

test('codes from a withdrawn batch stop working, but points already claimed are kept', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes, batchId } = await makeCodes(admin, { points: 10 });
  const alice = await customerAgent(app);
  await alice.post('/api/claim').send({ code: codes[0] }).expect(200);

  await admin.post(`/api/admin/batches/${batchId}/void`).send({}).expect(200);
  const res = await alice.post('/api/claim').send({ code: codes[1] }).expect(410);
  assert.match(res.body.error, /withdrawn/);
  assert.equal(await balance(alice), 10);
  await admin.post(`/api/admin/batches/${batchId}/void`).send({}).expect(404);
});

test('guessing is stopped after too many failed attempts, even with a valid code', async (t) => {
  const { app } = makeApp(t, { maxFailedClaimsPerCustomer: 3 });
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin);
  const mallory = await customerAgent(app);

  for (let i = 0; i < 3; i++) await mallory.post('/api/claim').send({ code: 'AAAA-AAAA-AAAA' }).expect(404);
  const blocked = await mallory.post('/api/claim').send({ code: codes[0] }).expect(429);
  assert.match(blocked.body.error, /Too many/);

  // Other customers are not affected, and the blocked attempt did not use up the code.
  const alice = await customerAgent(app);
  await alice.post('/api/claim').send({ code: codes[0] }).expect(200);
});

test('failed attempts are also limited per IP address, across accounts', async (t) => {
  const { app } = makeApp(t, { maxFailedClaimsPerCustomer: 100, maxFailedClaimsPerIp: 4 });
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin);
  const accounts = await Promise.all([customerAgent(app), customerAgent(app)]);

  for (let i = 0; i < 4; i++) await accounts[i % 2].post('/api/claim').send({ code: 'AAAA-AAAA-AAAA' }).expect(404);
  // A fresh account from the same address is blocked too.
  const fresh = await customerAgent(app);
  await fresh.post('/api/claim').send({ code: codes[0] }).expect(429);
});

test('a suspended customer cannot claim codes', async (t) => {
  const { app, db } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin);
  const alice = await customerAgent(app);
  const { id } = db.prepare('SELECT id FROM customers WHERE email = ?').get(alice.email);

  await admin.post(`/api/admin/customers/${id}/status`).send({ status: 'suspended' }).expect(200);
  const res = await alice.post('/api/claim').send({ code: codes[0] }).expect(403);
  assert.match(res.body.error, /suspended/);

  await admin.post(`/api/admin/customers/${id}/status`).send({ status: 'active' }).expect(200);
  await alice.post('/api/claim').send({ code: codes[0] }).expect(200);
});

test('claiming requires login', async (t) => {
  const { app } = makeApp(t);
  const request = require('supertest');
  await request(app).post('/api/claim').send({ code: 'AAAA-AAAA-AAAA' }).expect(401);
});

test('every attempt is recorded with outcome, IP and only the last 4 characters of the code', async (t) => {
  const { app, db } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin);
  const alice = await customerAgent(app);
  await alice.post('/api/claim').send({ code: codes[0] }).expect(200);
  await alice.post('/api/claim').send({ code: codes[0] }).expect(409);
  await alice.post('/api/claim').send({ code: 'AAAA-BBBB-CCCC' }).expect(404);

  const rows = db.prepare('SELECT outcome, code_hint, ip FROM claim_attempts ORDER BY id').all();
  assert.deepEqual(rows.map((r) => r.outcome), ['ok', 'already_claimed', 'invalid']);
  assert.equal(rows[2].code_hint, 'CCCC');
  assert.ok(rows.every((r) => r.ip));
});

test('the database stores only hashes of codes, never the codes themselves', async (t) => {
  const { app, db } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin, { quantity: 20 });
  const dump = JSON.stringify(db.prepare('SELECT * FROM codes').all());
  for (const c of codes) {
    assert.equal(dump.includes(c), false);
    assert.equal(dump.includes(c.replace(/-/g, '')), false);
  }
});
