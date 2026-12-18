// Tall Timbers General Store – charges app (Cloudflare Worker)
// Serves the app (files from /public, bundled at build time) and the /api/*.
import ASSETS from './assets.generated.js';

const SESSION_COOKIE = '__Host-tt_session';
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100000; // Workers' maximum for PBKDF2
const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
const LOGIN_MAX_FAILS = 8;
const LOGIN_WINDOW_MIN = 15;

/* ---------------- helpers ---------------- */
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
const err = (status, message) => json({ error: message }, status);
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

async function verifyPassword(password, stored) {
  const [scheme, iter, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2') return false;
  const got = await pbkdf2(password, unb64(salt), Number(iter));
  return timingSafeEqual(got, unb64(hash));
}

async function sha256(s) {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function getCookie(req, name) {
  const header = req.headers.get('cookie') || '';
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

const sessionCookie = (token, maxAge) =>
  `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

const cleanEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const passwordProblem = (p) => (String(p || '').length < 8 ? 'Password must be at least 8 characters' : null);

async function body(req) {
  try { return await req.json(); } catch { return {}; }
}

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, isAdmin: !!u.is_admin });

const chargeOut = (c) => ({
  id: c.id, number: c.number, managerId: c.manager_id, amount: c.amount,
  guest: c.guest, house: c.house, items: c.items, hasReceipt: !!c.receipt_key,
  createdBy: c.created_by_name || null, createdAt: c.created_at, sentAt: c.sent_at, paidAt: c.paid_at,
});

const managerOut = (m) => ({ id: m.id, name: m.name, company: m.company, email: m.email, createdAt: m.created_at });

/* ---------------- sessions ---------------- */
async function createSession(env, userId) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, expires).run();
  // Opportunistic cleanup of expired sessions and old login attempts.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()),
    env.DB.prepare('DELETE FROM login_attempts WHERE at < ?').bind(new Date(Date.now() - 864e5).toISOString()),
  ]);
  return sessionCookie(token, SESSION_DAYS * 86400);
}

async function currentUser(req, env) {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256(token), now()).first();
}

/* ---------------- settings ---------------- */
const SETTING_KEYS = ['storeName', 'payLink', 'payNote', 'cc'];

async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const out = { storeName: 'Tall Timbers General Store', payLink: '', payNote: '', cc: '' };
  for (const r of results) if (SETTING_KEYS.includes(r.key)) out[r.key] = r.value;
  return out;
}

async function nextInvoiceNumber(env) {
  const row = await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('counter', '1')
     ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1
     RETURNING value`
  ).first();
  return 'INV-' + String(row.value).padStart(4, '0');
}

/* ---------------- router ---------------- */
async function handleApi(req, env, url) {
  const path = url.pathname.replace(/\/+$/, '');
  const method = req.method;

  // Basic CSRF protection: state-changing requests must come from our own origin.
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return err(403, 'Bad origin');
  }

  /* ---- public endpoints ---- */
  if (path === '/api/me' && method === 'GET') {
    const user = await currentUser(req, env);
    if (user) return json({ user: publicUser(user), settings: await getSettings(env) });
    const any = await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first();
    return json({ user: null, needsSetup: !any }, 401);
  }

  if (path === '/api/setup' && method === 'POST') {
    const any = await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first();
    if (any) return err(403, 'Setup already done');
    const b = await body(req);
    const email = cleanEmail(b.email);
    if (!validEmail(email)) return err(400, 'Enter a valid email');
    const pw = passwordProblem(b.password);
    if (pw) return err(400, pw);
    const id = uid();
    await env.DB.prepare('INSERT INTO users (id, email, name, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .bind(id, email, String(b.name || '').trim(), await hashPassword(b.password), now()).run();
    return json({ ok: true }, 200, { 'set-cookie': await createSession(env, id) });
  }

  if (path === '/api/login' && method === 'POST') {
    const b = await body(req);
    const email = cleanEmail(b.email);
    const since = new Date(Date.now() - LOGIN_WINDOW_MIN * 60e3).toISOString();
    const fails = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE email = ? AND at > ?')
      .bind(email, since).first();
    if (fails.n >= LOGIN_MAX_FAILS) return err(429, `Too many attempts. Try again in ${LOGIN_WINDOW_MIN} minutes.`);

    const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    const ok = user ? await verifyPassword(String(b.password || ''), user.password_hash) : false;
    if (!ok) {
      await env.DB.prepare('INSERT INTO login_attempts (email, at) VALUES (?, ?)').bind(email, now()).run();
      return err(401, 'Wrong email or password');
    }
    await env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(email).run();
    return json({ ok: true }, 200, { 'set-cookie': await createSession(env, user.id) });
  }

  if (path === '/api/logout' && method === 'POST') {
    const token = getCookie(req, SESSION_COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  }

  /* ---- everything below requires login ---- */
  const user = await currentUser(req, env);
  if (!user) return err(401, 'Please log in');
  const requireAdmin = () => (user.is_admin ? null : err(403, 'Admins only'));

  // Change own password
  if (path === '/api/password' && method === 'POST') {
    const b = await body(req);
    if (!(await verifyPassword(String(b.current || ''), user.password_hash))) return err(400, 'Current password is wrong');
    const pw = passwordProblem(b.password);
    if (pw) return err(400, pw);
    const token = getCookie(req, SESSION_COOKIE);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(b.password), user.id),
      // Log out other devices, keep this one.
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, await sha256(token)),
    ]);
    return json({ ok: true });
  }

  /* ---- settings ---- */
  if (path === '/api/settings') {
    if (method === 'GET') return json(await getSettings(env));
    if (method === 'PUT') {
      const denied = requireAdmin(); if (denied) return denied;
      const b = await body(req);
      const stmts = SETTING_KEYS.filter((k) => k in b).map((k) =>
        env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .bind(k, String(b[k] ?? '').trim()));
      if (stmts.length) await env.DB.batch(stmts);
      return json(await getSettings(env));
    }
  }

  /* ---- users (admin) ---- */
  if (path === '/api/users') {
    const denied = requireAdmin(); if (denied) return denied;
    if (method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM users ORDER BY name, email').all();
      return json(results.map(publicUser));
    }
    if (method === 'POST') {
      const b = await body(req);
      const email = cleanEmail(b.email);
      if (!validEmail(email)) return err(400, 'Enter a valid email');
      const pw = passwordProblem(b.password);
      if (pw) return err(400, pw);
      if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return err(400, 'That email already has an account');
      const id = uid();
      await env.DB.prepare('INSERT INTO users (id, email, name, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, email, String(b.name || '').trim(), await hashPassword(b.password), b.isAdmin ? 1 : 0, now()).run();
      return json({ id });
    }
  }

  let m = path.match(/^\/api\/users\/([\w-]+)$/);
  if (m) {
    const denied = requireAdmin(); if (denied) return denied;
    const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(m[1]).first();
    if (!target) return err(404, 'Not found');
    if (method === 'DELETE') {
      if (target.id === user.id) return err(400, "You can't delete your own account");
      await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(target.id),
      ]);
      return json({ ok: true });
    }
    if (method === 'PATCH') {
      const b = await body(req);
      const stmts = [];
      if (b.password !== undefined) {
        const pw = passwordProblem(b.password);
        if (pw) return err(400, pw);
        stmts.push(env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(b.password), target.id));
        stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id));
      }
      if (b.isAdmin !== undefined) {
        if (target.id === user.id && !b.isAdmin) return err(400, "You can't remove your own admin access");
        stmts.push(env.DB.prepare('UPDATE users SET is_admin = ? WHERE id = ?').bind(b.isAdmin ? 1 : 0, target.id));
      }
      if (b.name !== undefined) stmts.push(env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(String(b.name).trim(), target.id));
      if (stmts.length) await env.DB.batch(stmts);
      return json({ ok: true });
    }
  }

  /* ---- property managers ---- */
  if (path === '/api/managers') {
    if (method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM managers ORDER BY name COLLATE NOCASE').all();
      return json(results.map(managerOut));
    }
    if (method === 'POST') {
      const b = await body(req);
      const name = String(b.name || '').trim();
      const email = cleanEmail(b.email);
      if (!name) return err(400, 'Name is required');
      if (!validEmail(email)) return err(400, 'Enter a valid email');
      const id = uid();
      await env.DB.prepare('INSERT INTO managers (id, name, company, email, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(id, name, String(b.company || '').trim(), email, now()).run();
      return json({ id });
    }
  }

  m = path.match(/^\/api\/managers\/([\w-]+)$/);
  if (m) {
    if (method === 'PUT') {
      const b = await body(req);
      const name = String(b.name || '').trim();
      const email = cleanEmail(b.email);
      if (!name) return err(400, 'Name is required');
      if (!validEmail(email)) return err(400, 'Enter a valid email');
      await env.DB.prepare('UPDATE managers SET name = ?, company = ?, email = ? WHERE id = ?')
        .bind(name, String(b.company || '').trim(), email, m[1]).run();
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM managers WHERE id = ?').bind(m[1]).run();
      return json({ ok: true });
    }
  }

  /* ---- charges ---- */
  if (path === '/api/charges') {
    if (method === 'GET') {
      const { results } = await env.DB.prepare(
        `SELECT c.*, COALESCE(NULLIF(u.name, ''), u.email) AS created_by_name
         FROM charges c LEFT JOIN users u ON u.id = c.created_by
         ORDER BY c.created_at DESC`
      ).all();
      return json(results.map(chargeOut));
    }
    if (method === 'POST') {
      const form = await req.formData();
      const managerId = String(form.get('managerId') || '');
      const amount = Math.round(parseFloat(form.get('amount')) * 100) / 100;
      const guest = String(form.get('guest') || '').trim();
      const house = String(form.get('house') || '').trim();
      const items = String(form.get('items') || '').trim();
      if (!(await env.DB.prepare('SELECT 1 FROM managers WHERE id = ?').bind(managerId).first())) return err(400, 'Pick a property manager');
      if (!(amount > 0)) return err(400, 'Enter an amount');
      if (!guest || !house || !items) return err(400, 'Guest, house and items are required');

      const id = uid();
      let receiptKey = null;
      const file = form.get('receipt');
      if (file && typeof file === 'object' && file.size > 0) {
        if (file.size > MAX_RECEIPT_BYTES) return err(400, 'Receipt photo is too large (10 MB max)');
        if (!String(file.type).startsWith('image/')) return err(400, 'Receipt must be an image');
        receiptKey = `receipts/${id}`;
        await env.RECEIPTS.put(receiptKey, file.stream(), { httpMetadata: { contentType: file.type } });
      }
      const number = await nextInvoiceNumber(env);
      await env.DB.prepare(
        `INSERT INTO charges (id, number, manager_id, amount, guest, house, items, receipt_key, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(id, number, managerId, amount, guest, house, items, receiptKey, user.id, now()).run();
      return json({ id, number });
    }
  }

  if (path === '/api/charges.csv' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT c.*, m.name AS m_name, m.company AS m_company, m.email AS m_email
       FROM charges c LEFT JOIN managers m ON m.id = c.manager_id ORDER BY c.created_at`
    ).all();
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Invoice', 'Date', 'Manager', 'Company', 'Manager email', 'Guest', 'House', 'Items', 'Amount', 'Sent', 'Paid']];
    for (const c of results) rows.push([c.number, c.created_at, c.m_name, c.m_company, c.m_email, c.guest, c.house, c.items, c.amount.toFixed(2), c.sent_at, c.paid_at]);
    return new Response(rows.map((r) => r.map(q).join(',')).join('\n'), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="charges-${now().slice(0, 10)}.csv"`,
        'cache-control': 'no-store',
      },
    });
  }

  m = path.match(/^\/api\/charges\/([\w-]+)(\/receipt)?$/);
  if (m) {
    const c = await env.DB.prepare('SELECT * FROM charges WHERE id = ?').bind(m[1]).first();
    if (!c) return err(404, 'Not found');

    if (m[2]) {
      if (method !== 'GET' || !c.receipt_key) return err(404, 'No receipt');
      const obj = await env.RECEIPTS.get(c.receipt_key);
      if (!obj) return err(404, 'No receipt');
      return new Response(obj.body, {
        headers: { 'content-type': obj.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'private, max-age=86400' },
      });
    }

    if (method === 'PATCH') {
      const b = await body(req);
      const stmts = [];
      if (b.sent !== undefined) stmts.push(env.DB.prepare('UPDATE charges SET sent_at = ? WHERE id = ?').bind(b.sent ? now() : null, c.id));
      if (b.paid !== undefined) stmts.push(env.DB.prepare('UPDATE charges SET paid_at = ? WHERE id = ?').bind(b.paid ? now() : null, c.id));
      if (stmts.length) await env.DB.batch(stmts);
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      const denied = requireAdmin(); if (denied) return denied;
      if (c.receipt_key) await env.RECEIPTS.delete(c.receipt_key);
      await env.DB.prepare('DELETE FROM charges WHERE id = ?').bind(c.id).run();
      return json({ ok: true });
    }
  }

  return err(404, 'Not found');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(req, env, url);
      } catch (e) {
        console.error(e);
        return err(500, 'Something went wrong');
      }
    }
    return serveAsset(req, url);
  },
};

/* ---------------- static files ---------------- */
const assetCache = new Map();
function serveAsset(req, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!ASSETS[p]) p = '/index.html'; // single-page app fallback
  let a = assetCache.get(p);
  if (!a) {
    const { type, b64 } = ASSETS[p];
    a = { type, bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), etag: `"${b64.length.toString(36)}-${b64.slice(-12)}"` };
    assetCache.set(p, a);
  }
  const headers = {
    'content-type': a.type,
    etag: a.etag,
    // Images rarely change; everything else revalidates so updates show up right away.
    'cache-control': a.type.startsWith('image/') ? 'public, max-age=86400' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  };
  if (p === '/index.html') headers['x-frame-options'] = 'DENY';
  if (req.headers.get('if-none-match') === a.etag) return new Response(null, { status: 304, headers });
  return new Response(req.method === 'HEAD' ? null : a.bytes, { headers });
}
