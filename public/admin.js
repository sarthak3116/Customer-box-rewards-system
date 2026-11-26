(() => {
  const $ = (id) => document.getElementById(id);
  const OUTCOME = { invalid: 'Wrong code', already_claimed: 'Already claimed', void: 'Withdrawn batch', rate_limited: 'Blocked (too many)' };
  const FLAG_AT = 5; // failed attempts in 24 h that highlight a customer

  const flash = (text, kind = 'success') => {
    showMessage($('msg'), text, kind);
    if (text) $('msg').scrollIntoView({ block: 'nearest' });
  };

  /** Runs an admin action, shows its result and reloads the dashboard. */
  async function act(method, url, data, success) {
    const res = await api(method, url, data);
    if (res.status === 401) return load();
    flash(res.ok ? success : res.body.error || 'Something went wrong.', res.ok ? 'success' : 'error');
    if (res.ok) await load();
    return res;
  }

  const empty = (cols, text) => el('tr', {}, el('td', { colspan: cols, class: 'hint' }, text));

  // ---- Rendering --------------------------------------------------------------------------

  function renderStats(s) {
    const tile = (label, value, warn) => el('div', { class: `stat${warn ? ' warn' : ''}` }, el('span', {}, label), el('strong', {}, value));
    $('stats').replaceChildren(
      tile('Customers', fmtNum(s.customers)),
      tile('Codes printed', fmtNum(s.codesIssued)),
      tile('Codes claimed', `${fmtNum(s.codesClaimed)} (${Math.round(s.claimRate * 100)}%)`),
      tile('Points outstanding', fmtNum(s.pointsOutstanding)),
      tile('Points spent', fmtNum(s.pointsSpent)),
      tile('Requests to send', fmtNum(s.pendingRedemptions), s.pendingRedemptions > 0),
      tile('Claims (24 h)', fmtNum(s.claims24h)),
      tile('Failed claims (24 h)', fmtNum(s.failedClaims24h), s.failedClaims24h > 0)
    );
  }

  function renderRedemptions(list) {
    $('redemptions').replaceChildren(
      ...list.map((r) =>
        el('tr', {},
          el('td', {}, r.id),
          el('td', {}, r.customer, el('br'), el('span', { class: 'hint' }, r.email)),
          el('td', {}, r.reward),
          el('td', { class: 'num' }, fmtNum(r.points)),
          el('td', {}, fmtDate(r.created_at)),
          el('td', {}, el('span', { class: `badge ${r.status}` }, r.status), r.admin_note ? el('div', { class: 'hint' }, r.admin_note) : null),
          el('td', { class: 'actions' },
            r.status === 'pending' && [
              el('button', { type: 'button', onclick: () => act('POST', `/api/admin/redemptions/${r.id}`, { decision: 'fulfilled' }, `Request #${r.id} marked as sent.`) }, 'Mark sent'),
              el('button', { type: 'button', class: 'secondary', onclick: () => {
                const note = prompt('Reason for rejecting (shown in the customer\'s history). Points will be refunded.');
                if (note !== null) act('POST', `/api/admin/redemptions/${r.id}`, { decision: 'rejected', note }, `Request #${r.id} rejected and points refunded.`);
              } }, 'Reject'),
            ])
        )
      )
    );
    if (!list.length) $('redemptions').append(empty(7, 'No requests yet.'));
  }

  function renderAttempts(list) {
    $('attempts').replaceChildren(
      ...list.map((a) =>
        el('tr', {},
          el('td', {}, fmtDate(a.created_at)),
          el('td', {}, a.email),
          el('td', {}, a.ip),
          el('td', {}, OUTCOME[a.outcome] || a.outcome),
          el('td', { class: 'mono' }, a.code_hint ? `…${a.code_hint}` : ''))
      )
    );
    if (!list.length) $('attempts').append(empty(5, 'No failed attempts.'));
  }

  function renderCustomers(list) {
    $('customers').replaceChildren(
      ...list.map((c) => {
        const suspended = c.status === 'suspended';
        return el('tr', { class: c.failed_24h >= FLAG_AT ? 'flag' : '' },
          el('td', {}, c.name, el('br'), el('span', { class: 'hint' }, c.email)),
          el('td', { class: 'num' }, fmtNum(c.balance)),
          el('td', { class: 'num' }, fmtNum(c.codes_claimed)),
          el('td', { class: 'num' }, fmtNum(c.failed_24h)),
          el('td', {}, el('span', { class: `badge ${c.status}` }, c.status)),
          el('td', { class: 'actions' },
            el('button', { type: 'button', class: 'secondary', onclick: () => {
              const points = prompt(`Points to add to ${c.email} (use a minus sign to remove):`);
              if (points === null) return;
              const note = prompt('Reason (required, shown in the customer\'s history):');
              if (note !== null) act('POST', `/api/admin/customers/${c.id}/adjust`, { points: points.trim(), note }, `Points adjusted for ${c.email}.`);
            } }, 'Adjust points'),
            el('button', { type: 'button', class: suspended ? 'secondary' : 'danger', onclick: () => {
              const status = suspended ? 'active' : 'suspended';
              if (confirm(`${suspended ? 'Reactivate' : 'Suspend'} ${c.email}?${suspended ? '' : ' They will not be able to claim codes or redeem rewards.'}`)) {
                act('POST', `/api/admin/customers/${c.id}/status`, { status }, `${c.email} is now ${status}.`);
              }
            } }, suspended ? 'Reactivate' : 'Suspend'))
        );
      })
    );
    if (!list.length) $('customers').append(empty(6, 'No customers yet.'));
  }

  function renderBatches(list) {
    $('batches').replaceChildren(
      ...list.map((b) =>
        el('tr', { class: b.status === 'void' ? 'muted' : '' },
          el('td', {}, b.id),
          el('td', {}, `${b.product} (${b.sku}, ${b.points} pts)`),
          el('td', {}, b.note),
          el('td', { class: 'num' }, fmtNum(b.quantity)),
          el('td', { class: 'num' }, `${fmtNum(b.claimed)} (${Math.round((b.claimed / b.quantity) * 100)}%)`),
          el('td', {}, fmtDate(b.created_at)),
          el('td', {}, el('span', { class: `badge ${b.status}` }, b.status === 'void' ? 'withdrawn' : 'active')),
          el('td', { class: 'actions' },
            b.status === 'active' &&
              el('button', { type: 'button', class: 'danger', onclick: () => {
                if (confirm(`Withdraw batch #${b.id}? Its ${b.quantity - b.claimed} unclaimed codes will stop working. Points already claimed are kept.`)) {
                  act('POST', `/api/admin/batches/${b.id}/void`, {}, `Batch #${b.id} withdrawn.`);
                }
              } }, 'Withdraw')))
      )
    );
    if (!list.length) $('batches').append(empty(8, 'No codes generated yet.'));
  }

  function renderProducts(list) {
    $('products').replaceChildren(
      ...list.map((p) => el('tr', {}, el('td', {}, p.name), el('td', { class: 'mono' }, p.sku), el('td', { class: 'num' }, fmtNum(p.points))))
    );
    if (!list.length) $('products').append(empty(3, 'Add a product before generating codes.'));
    $('batch-product').replaceChildren(...list.map((p) => el('option', { value: p.id }, `${p.name} (${p.sku})`)));
  }

  function renderRewards(list) {
    $('rewards').replaceChildren(
      ...list.map((r) =>
        el('tr', { class: r.active ? '' : 'muted' },
          el('td', {}, r.name, r.description ? el('div', { class: 'hint' }, r.description) : null),
          el('td', { class: 'num' }, fmtNum(r.points_cost)),
          el('td', { class: 'num' }, r.stock === null ? 'unlimited' : fmtNum(r.stock)),
          el('td', {}, r.active ? 'Yes' : 'No'),
          el('td', { class: 'actions' },
            el('button', { type: 'button', class: 'secondary', onclick: () => {
              const v = prompt('New stock (leave empty for unlimited):', r.stock === null ? '' : r.stock);
              if (v !== null) act('PATCH', `/api/admin/rewards/${r.id}`, { stock: v.trim() === '' ? null : v.trim() }, 'Stock updated.');
            } }, 'Set stock'),
            el('button', { type: 'button', class: 'secondary', onclick: () =>
              act('PATCH', `/api/admin/rewards/${r.id}`, { active: !r.active }, r.active ? 'Reward hidden.' : 'Reward shown.') },
            r.active ? 'Hide' : 'Show'))
        )
      )
    );
    if (!list.length) $('rewards').append(empty(5, 'No rewards yet.'));
  }

  // ---- Forms ---------------------------------------------------------------------------------

  function downloadCsv(batch) {
    const rows = [['code', 'claim_url', 'product_sku', 'batch'], ...batch.codes.map((c) => [c.code, c.url, batch.product.sku, batch.batchId])];
    const blob = new Blob([rows.map((r) => r.join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' });
    const a = el('a', { href: URL.createObjectURL(blob), download: `codes-batch-${batch.batchId}-${batch.product.sku}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
  }

  $('batch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const res = await act('POST', '/api/admin/batches', { productId: Number(d.productId), quantity: Number(d.quantity), note: d.note },
      'Codes generated and downloaded. Keep the CSV file safe: it is the only copy.');
    if (res && res.ok) downloadCsv(res.body);
  });

  $('product-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const res = await act('POST', '/api/admin/products', { ...d, points: Number(d.points) }, `Product "${d.name}" added.`);
    if (res && res.ok) e.target.reset();
  });

  $('reward-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const res = await act('POST', '/api/admin/rewards',
      { ...d, pointsCost: Number(d.pointsCost), stock: d.stock === '' ? null : Number(d.stock) }, `Reward "${d.name}" added.`);
    if (res && res.ok) e.target.reset();
  });

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await api('POST', '/api/admin/login', formData(e.target));
    if (!res.ok) return showMessage($('login-msg'), res.body.error || 'Login failed.');
    e.target.reset();
    showMessage($('login-msg'), '');
    load();
  });

  $('logout').addEventListener('click', async () => {
    await api('POST', '/api/logout');
    flash('');
    load();
  });

  // ---- Loading ------------------------------------------------------------------------------------

  async function load() {
    const res = await api('GET', '/api/admin/overview');
    $('login').hidden = res.ok;
    $('app').hidden = !res.ok;
    $('logout').hidden = !res.ok;
    if (!res.ok) return;
    const d = res.body;
    renderStats(d.stats);
    renderRedemptions(d.redemptions);
    renderAttempts(d.failedAttempts);
    renderCustomers(d.customers);
    renderBatches(d.batches);
    renderProducts(d.products);
    renderRewards(d.rewards);
  }

  load();
})();
