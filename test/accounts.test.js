const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp, adminAgent, customerAgent, makeCodes, ADMIN_PASSWORD } = require('./helpers');

// ---- Customers ------------------------------------------------------------------------

test('sign up validates input and rejects duplicate emails', async (t) => {
  const { app } = makeApp(t);
  const signup = (body) => request(app).post('/api/signup').send(body);
  await signup({ email: 'not-an-email', name: 'A', password: 'password123' }).expect(400);
  await signup({ email: 'a@example.com', name: '', password: 'password123' }).expect(400);
  await signup({ email: 'a@example.com', name: 'A', password: 'short' }).expect(400);
  await signup({ email: 'A@Example.com', name: 'A', password: 'password123' }).expect(201);
  await signup({ email: 'a@example.com', name: 'B', password: 'password123' }).expect(409);
});

test('passwords are stored hashed and session cookies are HttpOnly and SameSite', async (t) => {
  const { app, db } = makeApp(t);
  const res = await request(app)
    .post('/api/signup')
    .send({ email: 'a@example.com', name: 'A', password: 'password123' })
    .expect(201);
  const cookie = res.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  const row = db.prepare('SELECT password_hash FROM customers').get();
  assert.match(row.password_hash, /^scrypt\$/);
  assert.equal(row.password_hash.includes('password123'), false);
  const token = cookie.split(';')[0].split('=')[1];
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM sessions').all()).includes(token), false);
});

test('login works with the right password, gives the same error for unknown email or wrong password', async (t) => {
  const { app } = makeApp(t);
  await request(app).post('/api/signup').send({ email: 'a@example.com', name: 'A', password: 'password123' });
  const wrong = await request(app).post('/api/login').send({ email: 'a@example.com', password: 'nope' }).expect(401);
  const unknown = await request(app).post('/api/login').send({ email: 'b@example.com', password: 'nope' }).expect(401);
  assert.equal(wrong.body.error, unknown.body.error);

  const agent = request.agent(app);
  await agent.post('/api/login').send({ email: ' A@EXAMPLE.COM ', password: 'password123' }).expect(200);
  await agent.get('/api/me').expect(200);
});

test('repeated failed logins are blocked', async (t) => {
  const { app } = makeApp(t);
  await request(app).post('/api/signup').send({ email: 'a@example.com', name: 'A', password: 'password123' });
  for (let i = 0; i < 10; i++) {
    await request(app).post('/api/login').send({ email: 'a@example.com', password: 'wrong' }).expect(401);
  }
  await request(app).post('/api/login').send({ email: 'a@example.com', password: 'password123' }).expect(429);
});

test('logging out ends the session', async (t) => {
  const { app } = makeApp(t);
  const alice = await customerAgent(app);
  await alice.post('/api/logout').send({}).expect(200);
  await alice.get('/api/me').expect(401);
});

// ---- Admin access ------------------------------------------------------------------------------

test('admin endpoints need the admin password; a customer session is not enough', async (t) => {
  const { app } = makeApp(t);
  await request(app).get('/api/admin/overview').expect(401);
  await request(app).post('/api/admin/login').send({ password: 'wrong' }).expect(401);
  const alice = await customerAgent(app);
  await alice.get('/api/admin/overview').expect(401);
  await alice.post('/api/admin/products').send({ name: 'X', sku: 'X', points: 1 }).expect(401);
  const admin = await adminAgent(app);
  await admin.get('/api/admin/overview').expect(200);
});

test('repeated wrong admin passwords are blocked', async (t) => {
  const { app } = makeApp(t);
  for (let i = 0; i < 10; i++) await request(app).post('/api/admin/login').send({ password: 'guess' }).expect(401);
  await request(app).post('/api/admin/login').send({ password: ADMIN_PASSWORD }).expect(429);
});

test('state-changing requests must be JSON (blocks cross-site form posts)', async (t) => {
  const { app } = makeApp(t);
  const alice = await customerAgent(app);
  await alice.post('/api/claim').type('form').send('code=AAAA-AAAA-AAAA').expect(415);
  await alice.post('/api/logout').type('form').send('').expect(415);
  await alice.get('/api/me').expect(200);
});

// ---- Admin management and monitoring -------------------------------------------------------------

test('a batch returns each code once, with its claim link, and validates input', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const { body } = await makeCodes(admin, { quantity: 50, sku: 'mug-1' });
  assert.equal(body.codes.length, 50);
  assert.equal(new Set(body.codes.map((c) => c.code)).size, 50);
  assert.equal(body.codes[0].url, `https://rewards.example.com/?code=${body.codes[0].code}`);
  assert.equal(body.product.sku, 'MUG-1');

  await admin.post('/api/admin/batches').send({ productId: body.product.id, quantity: 0 }).expect(400);
  await admin.post('/api/admin/batches').send({ productId: body.product.id, quantity: 10_001 }).expect(400);
  await admin.post('/api/admin/batches').send({ productId: body.product.id, quantity: '' }).expect(400);
  await admin.post('/api/admin/batches').send({ productId: 999, quantity: 1 }).expect(404);
  await admin.post('/api/admin/products').send({ name: 'Dup', sku: 'MUG-1', points: 5 }).expect(409);
});

test('reward stock can be set and cleared, and bad values are rejected', async (t) => {
  const { app, db } = makeApp(t);
  const admin = await adminAgent(app);
  const { body } = await admin.post('/api/admin/rewards').send({ name: 'Cap', pointsCost: 5, stock: '' }).expect(201);
  const stock = () => db.prepare('SELECT stock FROM rewards WHERE id = ?').get(body.id).stock;
  assert.equal(stock(), null, 'empty means unlimited');

  await admin.patch(`/api/admin/rewards/${body.id}`).send({ stock: '7' }).expect(200);
  assert.equal(stock(), 7);
  await admin.patch(`/api/admin/rewards/${body.id}`).send({ stock: 'abc' }).expect(400);
  await admin.patch(`/api/admin/rewards/${body.id}`).send({ stock: -1 }).expect(400);
  assert.equal(stock(), 7);
  await admin.patch(`/api/admin/rewards/${body.id}`).send({ stock: null }).expect(200);
  assert.equal(stock(), null);
});

test('the dashboard reports codes, points, requests and suspicious activity', async (t) => {
  const { app } = makeApp(t);
  const admin = await adminAgent(app);
  const { codes } = await makeCodes(admin, { points: 10, quantity: 4 });
  const rewardId = (await admin.post('/api/admin/rewards').send({ name: 'Cap', pointsCost: 15 })).body.id;
  const alice = await customerAgent(app, 'Alice');
  const mallory = await customerAgent(app, 'Mallory');

  await alice.post('/api/claim').send({ code: codes[0] }).expect(200);
  await alice.post('/api/claim').send({ code: codes[1] }).expect(200);
  await alice.post('/api/redeem').send({ rewardId }).expect(201);
  await mallory.post('/api/claim').send({ code: codes[0] }).expect(409);
  for (let i = 0; i < 5; i++) await mallory.post('/api/claim').send({ code: `AAAA-AAAA-AAA${i}` }).expect(404);

  const { body } = await admin.get('/api/admin/overview').expect(200);
  assert.deepEqual(body.stats, {
    customers: 2,
    codesIssued: 4,
    codesClaimed: 2,
    claimRate: 0.5,
    pointsIssued: 20,
    pointsSpent: 15,
    pointsOutstanding: 5,
    pendingRedemptions: 1,
    claims24h: 2,
    failedClaims24h: 6,
  });
  assert.equal(body.batches[0].claimed, 2);
  assert.equal(body.redemptions[0].status, 'pending');
  assert.equal(body.customers[0].email, mallory.email, 'most failed attempts listed first');
  assert.equal(body.customers[0].failed_24h, 6);
  assert.equal(body.failedAttempts.length, 6);
  assert.ok(body.failedAttempts.some((a) => a.outcome === 'already_claimed'));

  const detail = await admin.get(`/api/admin/customers/${body.customers[0].id}`).expect(200);
  assert.equal(detail.body.attempts.length, 6);
});
