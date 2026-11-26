(() => {
  const $ = (id) => document.getElementById(id);
  // A code can arrive in the link printed as a QR code: /?code=XXXX-XXXX-XXXX
  let pendingCode = new URLSearchParams(location.search).get('code') || '';
  let balance = 0;

  const KIND_LABEL = { claim: 'Code claimed', redeem: 'Reward', refund: 'Refund', adjust: 'Adjustment' };

  // ---- Log in / sign up ---------------------------------------------------------------

  function selectTab(signup) {
    $('tab-login').setAttribute('aria-selected', String(!signup));
    $('tab-signup').setAttribute('aria-selected', String(signup));
    $('login-form').hidden = signup;
    $('signup-form').hidden = !signup;
    showMessage($('auth-msg'), '');
  }
  $('tab-login').addEventListener('click', () => selectTab(false));
  $('tab-signup').addEventListener('click', () => selectTab(true));

  async function authSubmit(e, url) {
    e.preventDefault();
    const res = await api('POST', url, formData(e.target));
    if (!res.ok) return showMessage($('auth-msg'), res.body.error || 'Something went wrong.');
    e.target.reset();
    load();
  }
  $('login-form').addEventListener('submit', (e) => authSubmit(e, '/api/login'));
  $('signup-form').addEventListener('submit', (e) => authSubmit(e, '/api/signup'));

  $('logout').addEventListener('click', async () => {
    await api('POST', '/api/logout');
    load();
  });

  // ---- Claim -----------------------------------------------------------------------------

  async function claim(code) {
    const res = await api('POST', '/api/claim', { code });
    if (res.ok) {
      showMessage($('claim-msg'), `+${res.body.points} points for your ${res.body.product}!`, 'success');
      $('claim-code').value = '';
    } else {
      showMessage($('claim-msg'), res.body.error || 'Could not claim that code.');
    }
    await refresh();
  }

  $('claim-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('claim-code').value.trim();
    if (!code) return showMessage($('claim-msg'), 'Enter the code printed inside your box.');
    claim(code);
  });

  // ---- Rewards -----------------------------------------------------------------------------

  async function redeem(reward) {
    if (!confirm(`Spend ${reward.points_cost} points on "${reward.name}"?`)) return;
    const res = await api('POST', '/api/redeem', { rewardId: reward.id });
    showMessage(
      $('redeem-msg'),
      res.ok ? `Done! We will send your ${res.body.reward} soon.` : res.body.error || 'Could not redeem.',
      res.ok ? 'success' : 'error'
    );
    await refresh();
  }

  function renderRewards(rewards) {
    $('rewards').replaceChildren(
      ...rewards.map((r) => {
        const soldOut = r.stock !== null && r.stock < 1;
        const short = balance < r.points_cost;
        return el(
          'li',
          {},
          el('div', {}, el('strong', {}, r.name), r.description ? el('p', { class: 'hint' }, r.description) : null),
          el(
            'button',
            { type: 'button', disabled: soldOut || short, onclick: () => redeem(r) },
            soldOut ? 'Out of stock' : `${fmtNum(r.points_cost)} points`
          )
        );
      })
    );
    if (!rewards.length) $('rewards').append(el('li', { class: 'hint' }, 'No rewards yet.'));
  }

  // ---- Loading ------------------------------------------------------------------------------

  async function refresh() {
    const [me, rewards] = await Promise.all([api('GET', '/api/me'), api('GET', '/api/rewards')]);
    if (!me.ok) return;
    const { customer, history: ledger, redemptions } = me.body;
    balance = me.body.balance;
    $('me-name').textContent = customer.name;
    $('me-balance').textContent = fmtNum(balance);
    $('me-suspended').hidden = customer.status === 'active';
    renderRewards(rewards.ok ? rewards.body : []);

    $('my-redemptions').replaceChildren(
      ...redemptions.map((r) =>
        el('tr', {}, el('td', {}, r.reward), el('td', {}, fmtNum(r.points)),
          el('td', {}, el('span', { class: `badge ${r.status}` }, r.status)), el('td', {}, fmtDate(r.created_at)))
      )
    );
    if (!redemptions.length) $('my-redemptions').append(el('tr', {}, el('td', { colspan: 4, class: 'hint' }, 'None yet.')));

    $('history').replaceChildren(
      ...ledger.map((h) =>
        el('tr', {}, el('td', {}, fmtDate(h.created_at)),
          el('td', {}, `${KIND_LABEL[h.kind]}${h.note ? `: ${h.note}` : ''}`),
          el('td', { class: `num ${h.points < 0 ? 'neg' : 'pos'}` }, `${h.points > 0 ? '+' : ''}${fmtNum(h.points)}`))
      )
    );
    if (!ledger.length) $('history').append(el('tr', {}, el('td', { colspan: 3, class: 'hint' }, 'No points yet.')));
  }

  async function load() {
    const me = await api('GET', '/api/me');
    const signedIn = me.ok;
    $('signed-in').hidden = !signedIn;
    $('signed-out').hidden = signedIn;
    $('logout').hidden = !signedIn;

    if (!signedIn) {
      $('code-waiting').hidden = !pendingCode;
      $('code-waiting').textContent = `Log in or create an account to claim code ${pendingCode}.`;
      return;
    }
    await refresh();
    if (pendingCode) {
      const code = pendingCode;
      pendingCode = '';
      history.replaceState(null, '', '/'); // so a page reload does not claim again
      $('claim-code').value = code;
      await claim(code);
    }
  }

  load();
})();
