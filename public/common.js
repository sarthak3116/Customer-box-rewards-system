/* Shared helpers for both pages. */

/** Calls the JSON API. Resolves to { ok, status, body }; never throws on HTTP errors. */
async function api(method, url, data) {
  const opts = { method, headers: {} };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(data || {});
  }
  try {
    const res = await fetch(url, opts);
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: { error: 'Network error. Please check your connection.' } };
  }
}

/** Builds an element. Text is always set with textContent, never parsed as HTML. */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function showMessage(target, text, kind = 'error') {
  target.textContent = text || '';
  target.className = `message ${kind}`;
  target.hidden = !text;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString() : '');
const fmtNum = (n) => Number(n).toLocaleString();
