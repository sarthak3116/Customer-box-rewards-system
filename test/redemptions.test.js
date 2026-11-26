const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, adminAgent, customerAgent, makeCodes, addReward, balance } = require('./helpers');

/** A customer holding `points` points, claimed from real codes. */
async function customerWithPoints(app, admin, points) {
  const { codes } = await makeCodes(admin, { points, quantity: 1 });
  const c = await customerAgent(app);
  await c.post('/api/claim').send({ code: codes[0] }).expect(200);
  return c;
}

test('redeeming deducts points and creates a pending request', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 30 });
  const alice = await customerWithPoints(app, admin, 50);

  const res = await alice.post('/api/redeem').send({ rewardId }).expect(201);
  assert.equal(res.body.balance, 20);
  const me = (await alice.get('/api/me')).body;
  assert.equal(me.balance, 20);
  assert.equal(me.redemptions[0].status, 'pending');
  assert.deepEqual(me.history.map((h) => h.kind), ['redeem', 'claim']);
});

test('a customer cannot redeem without enough points', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 30 });
  const alice = await customerWithPoints(app, admin, 20);
  const res = await alice.post('/api/redeem').send({ rewardId }).expect(400);
  assert.match(res.body.error, /need 30 points/);
  assert.equal(await balance(alice), 20);
});

test('simultaneous redemptions cannot spend more points than the customer has', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 10 });
  const alice = await customerWithPoints(app, admin, 25);

  const results = await Promise.all(Array.from({ length: 5 }, () => alice.post('/api/redeem').send({ rewardId })));
  assert.equal(results.filter((r) => r.status === 201).length, 2);
  assert.equal(results.filter((r) => r.status === 400).length, 3);
  assert.equal(await balance(alice), 5);
});

test('limited stock is respected', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 10, stock: 1 });
  const alice = await customerWithPoints(app, admin, 10);
  const bob = await customerWithPoints(app, admin, 10);

  await alice.post('/api/redeem').send({ rewardId }).expect(201);
  const res = await bob.post('/api/redeem').send({ rewardId }).expect(409);
  assert.match(res.body.error, /out of stock/);
  assert.equal(await balance(bob), 10);
});

test('rejecting a request refunds the points and the stock', async (t) => {
  const { app, db } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 10, stock: 1 });
  const alice = await customerWithPoints(app, admin, 10);
  const { body } = await alice.post('/api/redeem').send({ rewardId }).expect(201);

  await admin.post(`/api/admin/redemptions/${body.redemptionId}`).send({ decision: 'rejected', note: 'Address invalid' }).expect(200);
  assert.equal(await balance(alice), 10);
  assert.equal(db.prepare('SELECT stock FROM rewards WHERE id = ?').get(rewardId).stock, 1);
  const me = (await alice.get('/api/me')).body;
  assert.equal(me.redemptions[0].status, 'rejected');
  assert.equal(me.history[0].kind, 'refund');
});

test('a request can be decided only once', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 10 });
  const alice = await customerWithPoints(app, admin, 10);
  const { body } = await alice.post('/api/redeem').send({ rewardId }).expect(201);
  const url = `/api/admin/redemptions/${body.redemptionId}`;

  await admin.post(url).send({ decision: 'fulfilled' }).expect(200);
  await admin.post(url).send({ decision: 'rejected' }).expect(409); // no refund after sending
  await admin.post(url).send({ decision: 'maybe' }).expect(400);
  assert.equal(await balance(alice), 0);
});

test('hidden rewards cannot be redeemed', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 10 });
  const alice = await customerWithPoints(app, admin, 10);

  await admin.patch(`/api/admin/rewards/${rewardId}`).send({ active: false }).expect(200);
  assert.deepEqual((await alice.get('/api/rewards')).body, []);
  await alice.post('/api/redeem').send({ rewardId }).expect(404);
});

test('a suspended customer cannot redeem', async (t) => {
  const { app, db } = makeApp(t);
  const admin = await adminAgent(app);
  const rewardId = await addReward(admin, { pointsCost: 10 });
  const alice = await customerWithPoints(app, admin, 10);
  const { id } = db.prepare('SELECT id FROM customers WHERE email = ?').get(alice.email);
  await admin.post(`/api/admin/customers/${id}/status`).send({ status: 'suspended' }).expect(200);
  await alice.post('/api/redeem').send({ rewardId }).expect(403);
  assert.equal(await balance(alice), 10);
});

test('manual adjustments need a reason and cannot make a balance negative', async (t) => {
  const { app, db } = makeApp(t);
  const admin = await adminAgent(app);
  const alice = await customerWithPoints(app, admin, 10);
  const { id } = db.prepare('SELECT id FROM customers WHERE email = ?').get(alice.email);
  const url = `/api/admin/customers/${id}/adjust`;

  await admin.post(url).send({ points: 5 }).expect(400);
  await admin.post(url).send({ points: 0, note: 'x' }).expect(400);
  await admin.post(url).send({ points: '', note: 'x' }).expect(400);
  await admin.post(url).send({ points: true, note: 'x' }).expect(400);
  await admin.post(url).send({ points: -11, note: 'x' }).expect(400);
  await admin.post(url).send({ points: '15', note: 'Damaged box compensation' }).expect(200);
  await admin.post(url).send({ points: -5, note: 'Duplicate claim reversed' }).expect(200);
  assert.equal(await balance(alice), 20);
});
