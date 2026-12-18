'use strict';

/* ---------- Helpers ---------- */
const $ = (id) => document.getElementById(id);
const money = (n) => '$' + Number(n || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

async function api(path, { method = 'GET', json, form } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (json !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(json); }
  if (form) opts.body = form;
  let res;
  try { res = await fetch(path, opts); } catch { throw new ApiError(0, 'No connection. Check your internet and try again.'); }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && path !== '/api/me' && path !== '/api/login') showAuth(false);
    throw new ApiError(res.status, data?.error || `Error ${res.status}`, data);
  }
  return data;
}

// Wrap an async handler so errors show as a toast and the button can't be double-tapped.
function guarded(fn) {
  return async function (e) {
    const btn = e?.submitter || (e?.currentTarget?.tagName === 'BUTTON' ? e.currentTarget : null);
    if (btn) { if (btn.disabled) return; btn.disabled = true; }
    try { await fn.call(this, e); }
    catch (err) { if (err.status !== 401) toast(err.message || 'Something went wrong', 4000); }
    finally { if (btn) btn.disabled = false; }
  };
}

/* ---------- State ---------- */
let me = null;
let settings = {};
let managers = [];
let charges = [];

async function loadManagers() { managers = await api('/api/managers'); }
async function loadCharges() { charges = await api('/api/charges'); }

const managerById = (id) => managers.find((m) => m.id === id);
const managerLabel = (m) => (m ? (m.company ? `${m.name} (${m.company})` : m.name) : 'Unknown manager');

/* ---------- Auth ---------- */
let setupMode = false;

function showAuth(needsSetup) {
  me = null;
  setupMode = !!needsSetup;
  $('app').classList.add('hidden');
  $('tabbar').classList.add('hidden');
  $('auth').classList.remove('hidden');
  $('authTitle').textContent = setupMode ? 'Create the admin account' : 'Log in';
  $('authSubmit').textContent = setupMode ? 'Create account' : 'Log in';
  $('authHint').classList.toggle('hidden', !setupMode);
  $('authNameWrap').classList.toggle('hidden', !setupMode);
  $('authForgot').classList.toggle('hidden', setupMode);
  $('authPassword').autocomplete = setupMode ? 'new-password' : 'current-password';
  $('authError').classList.add('hidden');
  if ($('detail').open) $('detail').close();
}

async function enterApp(data) {
  me = data.user;
  settings = data.settings;
  document.body.classList.toggle('is-admin', !!me.isAdmin);
  applyTitle();
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('tabbar').classList.remove('hidden');
  await Promise.all([loadManagers(), loadCharges()]);
  show(managers.length ? 'charge' : 'managers');
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('authSubmit');
  btn.disabled = true;
  $('authError').classList.add('hidden');
  try {
    const payload = { email: $('authEmail').value, password: $('authPassword').value };
    if (setupMode) await api('/api/setup', { method: 'POST', json: { ...payload, name: $('authName').value } });
    else await api('/api/login', { method: 'POST', json: payload });
    $('authPassword').value = '';
    await enterApp(await api('/api/me'));
  } catch (err) {
    $('authError').textContent = err.message;
    $('authError').classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

$('logoutBtn').addEventListener('click', guarded(async () => {
  await api('/api/logout', { method: 'POST' });
  showAuth(false);
}));

$('pwForm').addEventListener('submit', guarded(async (e) => {
  e.preventDefault();
  await api('/api/password', { method: 'POST', json: { current: $('pwCurrent').value, password: $('pwNew').value } });
  $('pwForm').reset();
  toast('Password changed');
}));

/* ---------- Navigation ---------- */
function show(view) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'history') { renderHistory(); refreshCharges(); }
  if (view === 'managers') renderManagers();
  if (view === 'charge') renderChargeForm();
  if (view === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

// Pull fresh data (another staff member may have added charges).
async function refreshCharges() {
  try { await Promise.all([loadManagers(), loadCharges()]); renderHistory(); } catch { /* shown elsewhere */ }
}

document.querySelectorAll('.tabbar button').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-goto]');
  if (a) { e.preventDefault(); show(a.dataset.goto); }
});

/* ---------- Receipt images ---------- */
async function compressImage(file, maxDim = 1600, quality = 0.8) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob((b) => resolve(b || file), 'image/jpeg', quality));
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

let pendingReceipt = null;
$('cReceipt').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  const prev = $('cReceiptPreview');
  if (!f) { pendingReceipt = null; prev.classList.add('hidden'); return; }
  pendingReceipt = await compressImage(f);
  if (prev.src) URL.revokeObjectURL(prev.src);
  prev.src = URL.createObjectURL(pendingReceipt);
  prev.classList.remove('hidden');
});

/* ---------- New charge ---------- */
function renderChargeForm() {
  const sel = $('cManager');
  const current = sel.value || localStorage.getItem('lastManager') || '';
  sel.innerHTML = '<option value="">Select a property manager…</option>' +
    managers.map((m) => `<option value="${esc(m.id)}">${esc(managerLabel(m))} — ${esc(m.email)}</option>`).join('');
  if (managers.some((m) => m.id === current)) sel.value = current;
  $('noManagers').classList.toggle('hidden', managers.length > 0);
  renderHouseSuggestions();
}

function renderHouseSuggestions() {
  const mid = $('cManager').value;
  const houses = [...new Set(charges.filter((c) => !mid || c.managerId === mid).map((c) => c.house))];
  $('houseList').innerHTML = houses.map((h) => `<option value="${esc(h)}">`).join('');
}
$('cManager').addEventListener('change', renderHouseSuggestions);

$('chargeForm').addEventListener('submit', guarded(async (e) => {
  e.preventDefault();
  const managerId = $('cManager').value;
  if (!managerId) { toast('Pick a property manager'); return; }
  const form = new FormData();
  form.set('managerId', managerId);
  form.set('amount', $('cAmount').value);
  form.set('guest', $('cGuest').value);
  form.set('house', $('cHouse').value);
  form.set('items', $('cItems').value);
  if (pendingReceipt) form.set('receipt', pendingReceipt, 'receipt.jpg');

  const { id, number } = await api('/api/charges', { method: 'POST', form });
  localStorage.setItem('lastManager', managerId);
  await loadCharges();

  $('chargeForm').reset();
  $('cManager').value = managerId;
  pendingReceipt = null;
  $('cReceiptPreview').classList.add('hidden');

  toast(`Saved ${number}`);
  openDetail(id, true);
}));

/* ---------- Sending ---------- */
function buildEmail(c) {
  const m = managerById(c.managerId);
  const store = settings.storeName || 'Tall Timbers General Store';
  const subject = `${store} charge ${c.number}: ${money(c.amount)} – ${c.guest} at ${c.house}`;
  const lines = [
    `Hi ${m ? m.name.split(' ')[0] : 'there'},`,
    '',
    `${c.guest}, staying at ${c.house}, made a purchase at ${store}. Here are the details:`,
    '',
    `Invoice #: ${c.number}`,
    `Date: ${fmtDate(c.createdAt)}`,
    `Guest: ${c.guest}`,
    `Property: ${c.house}`,
    `Items: ${c.items}`,
    `Amount due: ${money(c.amount)}`,
    '',
  ];
  if (settings.payLink) lines.push(`Pay online: ${settings.payLink}`, '');
  if (settings.payNote) lines.push(settings.payNote, '');
  if (c.hasReceipt) lines.push('A photo of the receipt is attached (or available on request).', '');
  lines.push('Thank you!', store);
  return { to: m ? m.email : '', subject, body: lines.join('\n').trim() };
}

async function markSent(c) {
  await api(`/api/charges/${c.id}`, { method: 'PATCH', json: { sent: true } });
  await loadCharges();
}

async function sendByEmail(c) {
  const { to, subject, body } = buildEmail(c);
  const params = new URLSearchParams();
  if (settings.cc) params.set('cc', settings.cc);
  params.set('subject', subject);
  params.set('body', body);
  const q = params.toString().replace(/\+/g, '%20'); // some mail apps show '+' literally
  await markSent(c);
  window.location.href = `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?${q}`;
}

// Receipt blobs are fetched ahead of time so navigator.share() runs inside the tap gesture.
const receiptCache = new Map();
async function getReceiptBlob(c) {
  if (!receiptCache.has(c.id)) {
    const res = await fetch(`/api/charges/${c.id}/receipt`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Could not load receipt');
    receiptCache.set(c.id, await res.blob());
  }
  return receiptCache.get(c.id);
}

async function sendWithReceipt(c) {
  const { to, subject, body } = buildEmail(c);
  const blob = receiptCache.get(c.id);
  if (!blob) { toast('Receipt still loading, try again'); return; }
  const file = new File([blob], `${c.number}-receipt.jpg`, { type: blob.type || 'image/jpeg' });
  const clip = navigator.clipboard?.writeText(to).catch(() => {});
  try {
    await navigator.share({ title: subject, text: `To: ${to}\nSubject: ${subject}\n\n${body}`, files: [file] });
    await clip;
    await markSent(c);
    toast('Shared. (Manager email was copied — paste it into "To")', 4000);
  } catch (err) {
    if (err && err.name !== 'AbortError') toast('Sharing failed — try "Email charge" instead');
  }
}

const canShareFiles = () => {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File([''], 'x.jpg', { type: 'image/jpeg' })] }));
  } catch { return false; }
};

/* ---------- Detail dialog ---------- */
let detailId = null;

function openDetail(id, justSaved = false) {
  const c = charges.find((x) => x.id === id);
  if (!c) return;
  detailId = id;
  const m = managerById(c.managerId);
  const status = c.paidAt ? '<span class="badge paid">PAID</span>'
    : c.sentAt ? '<span class="badge unpaid">SENT · UNPAID</span>'
    : '<span class="badge draft">NOT SENT YET</span>';
  const receiptHtml = c.hasReceipt ? `<dt>Receipt</dt><dd><img class="detail-receipt" src="/api/charges/${esc(c.id)}/receipt" alt="Receipt"></dd>` : '';
  const shareBtn = c.hasReceipt && canShareFiles()
    ? '<button type="button" class="btn primary" id="dShare">Share with receipt photo</button>' : '';

  $('detailBody').innerHTML = `
    <h2>${justSaved ? 'Saved! Now send it: ' : ''}${esc(c.number)} · ${money(c.amount)}</h2>
    ${status}
    <dl class="kv" style="margin-top:12px">
      <dt>Property manager</dt><dd>${esc(managerLabel(m))}<br>${esc(m ? m.email : '')}</dd>
      <dt>Guest</dt><dd>${esc(c.guest)}</dd>
      <dt>House / property</dt><dd>${esc(c.house)}</dd>
      <dt>What they bought</dt><dd>${esc(c.items)}</dd>
      <dt>Date</dt><dd>${esc(fmtDate(c.createdAt))}${c.createdBy ? ` · entered by ${esc(c.createdBy)}` : ''}</dd>
      ${c.sentAt ? `<dt>Sent</dt><dd>${esc(fmtDate(c.sentAt))}</dd>` : ''}
      ${c.paidAt ? `<dt>Paid</dt><dd>${esc(fmtDate(c.paidAt))}</dd>` : ''}
      ${receiptHtml}
    </dl>
    ${shareBtn}`;

  const share = $('dShare');
  if (share) {
    getReceiptBlob(c).catch(() => {});
    share.addEventListener('click', guarded(async () => { await sendWithReceipt(c); refreshDetail(); }));
  }

  $('dSend').textContent = c.sentAt ? 'Email again' : 'Email charge';
  $('dPaid').textContent = c.paidAt ? 'Mark unpaid' : 'Mark paid';
  const dlg = $('detail');
  if (!dlg.open) dlg.showModal();
}

function refreshDetail() {
  if (detailId && $('detail').open) openDetail(detailId);
  if ($('view-history').classList.contains('active')) renderHistory();
}

const currentCharge = () => charges.find((x) => x.id === detailId);

$('dClose').addEventListener('click', () => { $('detail').close(); });
$('detail').addEventListener('close', () => { detailId = null; if ($('view-history').classList.contains('active')) renderHistory(); });
$('dSend').addEventListener('click', guarded(async () => {
  const c = currentCharge();
  if (c) { await sendByEmail(c); refreshDetail(); }
}));
$('dPaid').addEventListener('click', guarded(async () => {
  const c = currentCharge();
  if (!c) return;
  await api(`/api/charges/${c.id}`, { method: 'PATCH', json: { paid: !c.paidAt } });
  await loadCharges();
  refreshDetail();
}));
$('dDelete').addEventListener('click', guarded(async () => {
  const c = currentCharge();
  if (!c || !confirm(`Delete ${c.number} (${money(c.amount)})? This can't be undone.`)) return;
  await api(`/api/charges/${c.id}`, { method: 'DELETE' });
  await loadCharges();
  $('detail').close();
  toast('Charge deleted');
}));

/* ---------- History ---------- */
function renderHistory() {
  const fm = $('hFilterManager');
  const cur = fm.value;
  fm.innerHTML = '<option value="">All managers</option>' +
    managers.map((m) => `<option value="${esc(m.id)}">${esc(managerLabel(m))}</option>`).join('');
  fm.value = managers.some((m) => m.id === cur) ? cur : '';

  const status = $('hFilterStatus').value;
  const list = charges.filter((c) =>
    (!fm.value || c.managerId === fm.value) &&
    (status === 'all' || (status === 'paid' ? c.paidAt : !c.paidAt)));

  const total = list.reduce((s, c) => s + c.amount, 0);
  const label = status === 'unpaid' ? 'Outstanding' : status === 'paid' ? 'Paid' : 'Total';
  $('hSummary').innerHTML = `${label}: <span class="tot">${money(total)}</span> · ${list.length} charge${list.length === 1 ? '' : 's'}`;

  $('hList').innerHTML = list.length ? list.map((c) => {
    const m = managerById(c.managerId);
    const badge = c.paidAt ? '<span class="badge paid">PAID</span>'
      : c.sentAt ? '<span class="badge unpaid">UNPAID</span>'
      : '<span class="badge draft">NOT SENT</span>';
    return `<li class="clickable" data-id="${esc(c.id)}">
      <div class="main">
        <div class="title">${esc(c.guest)} · ${esc(c.house)}</div>
        <div class="sub">${esc(m ? m.name : 'Unknown')} · ${esc(c.number)} · ${esc(new Date(c.createdAt).toLocaleDateString())}${c.hasReceipt ? ' · 📎' : ''}</div>
      </div>
      <div class="right"><div class="amt">${money(c.amount)}</div>${badge}</div>
    </li>`;
  }).join('') : '<li class="empty">No charges here yet</li>';
}
$('hFilterManager').addEventListener('change', renderHistory);
$('hFilterStatus').addEventListener('change', renderHistory);
$('hList').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (li) openDetail(li.dataset.id);
});

/* ---------- Managers ---------- */
function renderManagers() {
  $('mList').innerHTML = managers.length ? managers.map((m) => {
    const owed = charges.filter((c) => c.managerId === m.id && !c.paidAt).reduce((s, c) => s + c.amount, 0);
    return `<li>
      <div class="main">
        <div class="title">${esc(managerLabel(m))}</div>
        <div class="sub">${esc(m.email)}</div>
        <div class="sub">Owes ${money(owed)}</div>
      </div>
      <div class="right">
        <button class="btn small" data-edit="${esc(m.id)}">Edit</button>
        <button class="btn small danger" data-del="${esc(m.id)}">Delete</button>
      </div>
    </li>`;
  }).join('') : '<li class="empty">No property managers yet</li>';
}

function resetManagerForm() {
  $('managerForm').reset();
  $('mId').value = '';
  $('mFormTitle').textContent = 'Add property manager';
  $('mCancel').classList.add('hidden');
}

$('managerForm').addEventListener('submit', guarded(async (e) => {
  e.preventDefault();
  const id = $('mId').value;
  const payload = { name: $('mName').value, company: $('mCompany').value, email: $('mEmail').value };
  if (id) await api(`/api/managers/${id}`, { method: 'PUT', json: payload });
  else await api('/api/managers', { method: 'POST', json: payload });
  await loadManagers();
  toast(id ? 'Manager updated' : 'Manager added');
  resetManagerForm();
  renderManagers();
}));
$('mCancel').addEventListener('click', resetManagerForm);

$('mList').addEventListener('click', guarded(async (e) => {
  const edit = e.target.closest('[data-edit]');
  const delBtn = e.target.closest('[data-del]');
  if (edit) {
    const m = managerById(edit.dataset.edit);
    $('mId').value = m.id;
    $('mName').value = m.name;
    $('mCompany').value = m.company || '';
    $('mEmail').value = m.email;
    $('mFormTitle').textContent = 'Edit property manager';
    $('mCancel').classList.remove('hidden');
    window.scrollTo(0, 0);
  } else if (delBtn) {
    const m = managerById(delBtn.dataset.del);
    const n = charges.filter((c) => c.managerId === m.id).length;
    const msg = n
      ? `Delete ${m.name}? Their ${n} past charge(s) will be kept but show as "Unknown manager".`
      : `Delete ${m.name}?`;
    if (!confirm(msg)) return;
    await api(`/api/managers/${m.id}`, { method: 'DELETE' });
    await loadManagers();
    renderManagers();
  }
}));

/* ---------- Settings, account, staff logins ---------- */
function renderSettings() {
  $('meLine').textContent = `Logged in as ${me.name ? me.name + ' · ' : ''}${me.email}${me.isAdmin ? ' (admin)' : ''}`;
  $('pwUser').value = me.email;
  $('sStoreName').value = settings.storeName || '';
  $('sPayLink').value = settings.payLink || '';
  $('sPayNote').value = settings.payNote || '';
  $('sCc').value = settings.cc || '';
  if (me.isAdmin) renderUsers();
}

function applyTitle() {
  const name = settings.storeName || 'Tall Timbers General Store';
  $('storeTitle').textContent = name;
  document.title = name + ' – Charges';
}

$('settingsForm').addEventListener('submit', guarded(async (e) => {
  e.preventDefault();
  settings = await api('/api/settings', {
    method: 'PUT',
    json: { storeName: $('sStoreName').value, payLink: $('sPayLink').value, payNote: $('sPayNote').value, cc: $('sCc').value },
  });
  applyTitle();
  toast('Settings saved');
}));

async function renderUsers() {
  const users = await api('/api/users').catch(() => []);
  $('uList').innerHTML = users.map((u) => `<li>
    <div class="main">
      <div class="title">${esc(u.name || u.email)}${u.isAdmin ? ' <span class="badge draft">ADMIN</span>' : ''}</div>
      <div class="sub">${esc(u.email)}</div>
    </div>
    <div class="right">
      <button class="btn small" data-reset="${esc(u.id)}" data-email="${esc(u.email)}">Reset password</button>
      ${u.id === me.id ? '' : `<button class="btn small danger" data-udel="${esc(u.id)}" data-email="${esc(u.email)}">Remove</button>`}
    </div>
  </li>`).join('');
}

$('userForm').addEventListener('submit', guarded(async (e) => {
  e.preventDefault();
  await api('/api/users', {
    method: 'POST',
    json: { name: $('uName').value, email: $('uEmail').value, password: $('uPassword').value, isAdmin: $('uAdmin').checked },
  });
  toast(`Login added for ${$('uEmail').value}. Give them their temporary password.`, 4500);
  $('userForm').reset();
  renderUsers();
}));

$('uList').addEventListener('click', guarded(async (e) => {
  const reset = e.target.closest('[data-reset]');
  const del = e.target.closest('[data-udel]');
  if (reset) {
    const pw = prompt(`New temporary password for ${reset.dataset.email} (at least 8 characters):`);
    if (!pw) return;
    await api(`/api/users/${reset.dataset.reset}`, { method: 'PATCH', json: { password: pw } });
    toast('Password reset. They will need to log in again.');
    if (reset.dataset.reset === me.id) showAuth(false);
  } else if (del) {
    if (!confirm(`Remove the login for ${del.dataset.email}?`)) return;
    await api(`/api/users/${del.dataset.udel}`, { method: 'DELETE' });
    renderUsers();
  }
}));

/* ---------- Start ---------- */
(async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    await enterApp(await api('/api/me'));
  } catch (err) {
    if (err.status === 401) showAuth(err.data?.needsSetup);
    else {
      showAuth(false);
      $('authError').textContent = err.message;
      $('authError').classList.remove('hidden');
    }
  }
})();
