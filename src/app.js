const path = require('node:path');
const express = require('express');

const auth = require('./auth');
const loyalty = require('./loyalty');
const { LoyaltyError } = loyalty;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Express 4 does not catch rejected promises, so async handlers pass errors on explicitly. */
const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function text(value, { field, min = 1, max = 200 }) {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (s.length < min || s.length > max) {
    throw new LoyaltyError(400, `${field} must be ${min === max ? min : `${min} to ${max}`} characters.`);
  }
  return s;
}

/** Strict integer parsing: Number() would turn "" into 0, true into 1 and [5] into 5. */
function toInt(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value)) return Number(value);
  return NaN;
}

function wholeNumber(value, { field, min, max }) {
  const n = toInt(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new LoyaltyError(400, `${field} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

const idParam = (req) => wholeNumber(req.params.id, { field: 'id', min: 1, max: Number.MAX_SAFE_INTEGER });

function createApp({ config, db, loginLimiter = new auth.LoginLimiter() }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
  app.use('/api', express.json({ limit: '10kb' }));

  // Blocks cross-site form posts (CSRF): a plain HTML form cannot send application/json,
  // and the session cookie is SameSite=Lax.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && !req.is('application/json')) {
      return res.status(415).json({ error: 'Requests must be sent as JSON.' });
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    req.session = auth.findSession(db, auth.readSessionCookie(req));
    next();
  });

  const requireCustomer = (req, res, next) =>
    req.session && req.session.customerId ? next() : res.status(401).json({ error: 'Please log in.' });
  const requireAdmin = (req, res, next) =>
    req.session && req.session.isAdmin ? next() : res.status(401).json({ error: 'Admin login required.' });

  function startSession(res, opts) {
    const { token, maxAgeSeconds } = auth.createSession(db, opts);
    res.setHeader('Set-Cookie', auth.sessionCookie(token, maxAgeSeconds, config.cookieSecure));
  }

  // ---- Customer accounts -----------------------------------------------------------

  app.post(
    '/api/signup',
    asyncRoute(async (req, res) => {
      const email = text(req.body.email, { field: 'Email', max: 254 }).toLowerCase();
      if (!EMAIL_RE.test(email)) throw new LoyaltyError(400, 'Please enter a valid email address.');
      const name = text(req.body.name, { field: 'Name', max: 80 });
      const password = typeof req.body.password === 'string' ? req.body.password : '';
      if (password.length < 8 || password.length > 200) {
        throw new LoyaltyError(400, 'Password must be at least 8 characters.');
      }
      if (db.prepare('SELECT 1 FROM customers WHERE email = ?').get(email)) {
        throw new LoyaltyError(409, 'An account with this email already exists. Please log in.');
      }
      const hash = await auth.hashPassword(password);
      const { lastInsertRowid } = db
        .prepare('INSERT INTO customers (email, name, password_hash) VALUES (?, ?, ?)')
        .run(email, name, hash);
      startSession(res, { customerId: Number(lastInsertRowid) });
      res.status(201).json({ ok: true });
    })
  );

  app.post(
    '/api/login',
    asyncRoute(async (req, res) => {
      const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body.password === 'string' ? req.body.password : '';
      const key = `customer|${req.ip}|${email}`;
      if (loginLimiter.isBlocked(key)) {
        throw new LoyaltyError(429, 'Too many failed logins. Please wait 15 minutes and try again.');
      }
      const customer = db.prepare('SELECT id, password_hash FROM customers WHERE email = ?').get(email);
      const ok = await auth.verifyPassword(password, customer ? customer.password_hash : auth.DUMMY_HASH);
      if (!customer || !ok) {
        loginLimiter.fail(key);
        throw new LoyaltyError(401, 'Wrong email or password.');
      }
      loginLimiter.reset(key);
      startSession(res, { customerId: customer.id });
      res.json({ ok: true });
    })
  );

  app.post('/api/logout', (req, res) => {
    auth.deleteSession(db, auth.readSessionCookie(req));
    res.setHeader('Set-Cookie', auth.sessionCookie('', 0, config.cookieSecure));
    res.json({ ok: true });
  });

  app.get('/api/me', requireCustomer, (req, res) => {
    const id = req.session.customerId;
    res.json({
      customer: db.prepare('SELECT email, name, status FROM customers WHERE id = ?').get(id),
      balance: loyalty.balanceOf(db, id),
      history: db
        .prepare('SELECT points, kind, note, created_at FROM ledger WHERE customer_id = ? ORDER BY id DESC LIMIT 50')
        .all(id),
      redemptions: db
        .prepare(
          `SELECT r.id, w.name AS reward, r.points, r.status, r.created_at
           FROM redemptions r JOIN rewards w ON w.id = r.reward_id
           WHERE r.customer_id = ? ORDER BY r.id DESC LIMIT 50`
        )
        .all(id),
    });
  });

  // ---- Earning and spending points ------------------------------------------------------

  app.post('/api/claim', requireCustomer, (req, res) => {
    const result = loyalty.claimCode(db, {
      customerId: req.session.customerId,
      rawCode: req.body.code,
      ip: req.ip,
      maxFailedPerCustomer: config.maxFailedClaimsPerCustomer,
      maxFailedPerIp: config.maxFailedClaimsPerIp,
    });
    res.json(result);
  });

  app.get('/api/rewards', (req, res) => {
    res.json(
      db
        .prepare(
          'SELECT id, name, description, points_cost, stock FROM rewards WHERE active = 1 ORDER BY points_cost'
        )
        .all()
    );
  });

  app.post('/api/redeem', requireCustomer, (req, res) => {
    const rewardId = wholeNumber(req.body.rewardId, { field: 'rewardId', min: 1, max: Number.MAX_SAFE_INTEGER });
    res.status(201).json(loyalty.redeemReward(db, { customerId: req.session.customerId, rewardId }));
  });

  // ---- Factory owner (admin) -------------------------------------------------------------------

  app.post('/api/admin/login', (req, res) => {
    const key = `admin|${req.ip}`;
    if (loginLimiter.isBlocked(key)) {
      throw new LoyaltyError(429, 'Too many failed logins. Please wait 15 minutes and try again.');
    }
    if (!auth.sameSecret(req.body.password, config.adminPassword)) {
      loginLimiter.fail(key);
      throw new LoyaltyError(401, 'Wrong password.');
    }
    loginLimiter.reset(key);
    startSession(res, { isAdmin: true });
    res.json({ ok: true });
  });

  app.use('/api/admin', requireAdmin);

  app.get('/api/admin/overview', (req, res) => {
    res.json({
      stats: loyalty.dashboard(db),
      products: db.prepare('SELECT id, name, sku, points FROM products ORDER BY name').all(),
      batches: loyalty.listBatches(db),
      rewards: db.prepare('SELECT * FROM rewards ORDER BY active DESC, points_cost').all(),
      redemptions: loyalty.listRedemptions(db),
      customers: loyalty.listCustomers(db),
      failedAttempts: loyalty.recentFailedAttempts(db),
    });
  });

  app.post('/api/admin/products', (req, res) => {
    const name = text(req.body.name, { field: 'Product name', max: 100 });
    const sku = text(req.body.sku, { field: 'SKU', max: 40 }).toUpperCase();
    const points = wholeNumber(req.body.points, { field: 'Points', min: 1, max: 100_000 });
    if (db.prepare('SELECT 1 FROM products WHERE sku = ?').get(sku)) {
      throw new LoyaltyError(409, 'A product with this SKU already exists.');
    }
    const { lastInsertRowid } = db
      .prepare('INSERT INTO products (name, sku, points) VALUES (?, ?, ?)')
      .run(name, sku, points);
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  app.post('/api/admin/batches', (req, res) => {
    const productId = wholeNumber(req.body.productId, { field: 'Product', min: 1, max: Number.MAX_SAFE_INTEGER });
    const quantity = wholeNumber(req.body.quantity, { field: 'Quantity', min: 1, max: loyalty.MAX_BATCH });
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 200) : '';
    const batch = loyalty.createBatch(db, { productId, quantity, note });
    res.status(201).json({
      batchId: batch.batchId,
      product: batch.product,
      codes: batch.codes.map((code) => ({ code, url: `${config.baseUrl}/?code=${code}` })),
    });
  });

  app.post('/api/admin/batches/:id/void', (req, res) => {
    loyalty.voidBatch(db, idParam(req));
    res.json({ ok: true });
  });

  app.post('/api/admin/rewards', (req, res) => {
    const name = text(req.body.name, { field: 'Reward name', max: 100 });
    const description = typeof req.body.description === 'string' ? req.body.description.trim().slice(0, 500) : '';
    const pointsCost = wholeNumber(req.body.pointsCost, { field: 'Points cost', min: 1, max: 10_000_000 });
    const stock =
      req.body.stock === null || req.body.stock === undefined || req.body.stock === ''
        ? null
        : wholeNumber(req.body.stock, { field: 'Stock', min: 0, max: 10_000_000 });
    const { lastInsertRowid } = db
      .prepare('INSERT INTO rewards (name, description, points_cost, stock) VALUES (?, ?, ?, ?)')
      .run(name, description, pointsCost, stock);
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  app.patch('/api/admin/rewards/:id', (req, res) => {
    const id = idParam(req);
    if (!db.prepare('SELECT 1 FROM rewards WHERE id = ?').get(id)) throw new LoyaltyError(404, 'Reward not found.');
    if ('active' in req.body) {
      db.prepare('UPDATE rewards SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, id);
    }
    if ('stock' in req.body) {
      const stock =
        req.body.stock === null ? null : wholeNumber(req.body.stock, { field: 'Stock', min: 0, max: 10_000_000 });
      db.prepare('UPDATE rewards SET stock = ? WHERE id = ?').run(stock, id);
    }
    res.json({ ok: true });
  });

  app.post('/api/admin/redemptions/:id', (req, res) => {
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 200) : '';
    res.json(loyalty.decideRedemption(db, { redemptionId: idParam(req), decision: req.body.decision, note }));
  });

  app.get('/api/admin/customers/:id', (req, res) => {
    const id = idParam(req);
    const customer = db.prepare('SELECT id, email, name, status, created_at FROM customers WHERE id = ?').get(id);
    if (!customer) throw new LoyaltyError(404, 'Customer not found.');
    res.json({
      customer,
      balance: loyalty.balanceOf(db, id),
      ledger: db.prepare('SELECT * FROM ledger WHERE customer_id = ? ORDER BY id DESC LIMIT 200').all(id),
      attempts: db.prepare('SELECT * FROM claim_attempts WHERE customer_id = ? ORDER BY id DESC LIMIT 200').all(id),
    });
  });

  app.post('/api/admin/customers/:id/status', (req, res) => {
    const status = req.body.status;
    if (!['active', 'suspended'].includes(status)) throw new LoyaltyError(400, 'Status must be active or suspended.');
    const { changes } = db.prepare('UPDATE customers SET status = ? WHERE id = ?').run(status, idParam(req));
    if (changes === 0) throw new LoyaltyError(404, 'Customer not found.');
    res.json({ ok: true });
  });

  app.post('/api/admin/customers/:id/adjust', (req, res) => {
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 200) : '';
    res.json(loyalty.adjustPoints(db, { customerId: idParam(req), points: toInt(req.body.points), note }));
  });

  // ---- Errors -------------------------------------------------------------------------------

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof LoyaltyError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      return res.status(400).json({ error: 'Invalid request body.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}

module.exports = { createApp };
