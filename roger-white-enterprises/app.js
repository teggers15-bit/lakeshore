// The rental system itself: sign-in, permissions, saving, backups. It does not know where it runs.
// server.js runs it on any computer with Node. worker.js runs it on Cloudflare.
const crypto = require('node:crypto');
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const COLL = ['units', 'leases', 'entries', 'apps', 'jobs', 'bills', 'shows', 'log', 'msgs', 'vendors'], META = ['v', 'live', 'open', 'seq', 'rules', 'house', 'decided'];
const DAY = 864e5;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS rows(coll TEXT, id TEXT, n INTEGER, json TEXT NOT NULL, PRIMARY KEY(coll,id))',
  'CREATE TABLE IF NOT EXISTS audit(n INTEGER PRIMARY KEY, at TEXT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL, args TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY, role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, email TEXT, lease TEXT, expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS codes(lease TEXT PRIMARY KEY, hash TEXT NOT NULL, tries INTEGER NOT NULL, expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS hits(k TEXT NOT NULL, at INTEGER NOT NULL)', 'CREATE INDEX IF NOT EXISTS hits_k ON hits(k,at)'];
const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
function addUser(db, email, role, pw) {
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Enter a valid email.');
  if (!['owner', 'office'].includes(role)) throw new Error('Role must be owner or office.');
  if (pw.length < 12) throw new Error('Use a password of at least 12 characters.');
  const salt = crypto.randomBytes(16).toString('hex'); email = email.toLowerCase();
  db.run('INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(email) DO UPDATE SET role=excluded.role,salt=excluded.salt,hash=excluded.hash', email, role, salt, scrypt(pw, salt));
  db.run('DELETE FROM sessions WHERE email=?', email);
}

// db: { all, get, run, tx }. RWE: the shared rules from index.html. setupCode: lets the first owner sign up, once.
function create({ db, html, RWE, tz = 'America/Chicago', insecure = false, setupCode = '', clock = () => new Date() }) {
  SCHEMA.forEach(q => db.run(q));
  const scripts = [...html.matchAll(/<script(?: id="\w+")?>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(clock()), ms = () => clock().getTime();
  // The whole business fits in memory (200 units is small). SQLite is the record; every change is written
  // in one transaction with its audit line before anyone is told it worked. Only one copy may run at a time.
  let S, stored;
  function load() {
    S = RWE.blank(); stored = new Map();
    for (const r of db.all('SELECT coll,id,json FROM rows ORDER BY coll,n')) { stored.set(r.coll + ':' + r.id, r.json); if (r.coll === 'meta') S[r.id] = JSON.parse(r.json); else S[r.coll].push(JSON.parse(r.json)); }
  }
  const PUT = 'INSERT INTO rows VALUES(?,?,?,?) ON CONFLICT(coll,id) DO UPDATE SET json=excluded.json', log = (...a) => db.run('INSERT INTO audit(at,who,action,args) VALUES(?,?,?,?)', ...a);
  function change(who, action, args, fn) {
    try {
      const out = fn(), dirty = [];
      const see = (c, id, n, v) => { const j = JSON.stringify(v), k = c + ':' + id; if (stored.get(k) !== j) dirty.push([k, c, id, n, j]); };
      for (const k of META) see('meta', k, 0, S[k]);
      for (const c of COLL) S[c].forEach((x, i) => see(c, x.id, i, x));
      if (dirty.length) {
        db.tx(() => { for (const [, ...r] of dirty) db.run(PUT, ...r); log(clock().toISOString(), who, action, JSON.stringify(args)); });
        for (const [k, , , , j] of dirty) stored.set(k, j);
      }
      return out;
    } catch (e) { load(); throw e; } // drop half-made changes
  }
  let ran = '';
  const daily = () => { const t = today(); if (ran !== t) { change('system', 'daily', { date: t }, () => RWE.assess(S, t)); db.run('DELETE FROM sessions WHERE expires<?', ms()); ran = t; } };
  load(); daily();

  const limit = (key, max, mins) => {
    const t = ms(); db.run('DELETE FROM hits WHERE at<?', t - 36e5);
    if (db.get('SELECT COUNT(*) c FROM hits WHERE k=? AND at>?', key, t - mins * 6e4).c >= max) throw Object.assign(new Error('Too many tries. Wait a few minutes.'), { code: 429 });
    db.run('INSERT INTO hits VALUES(?,?)', key, t);
  };
  const cookieName = insecure ? 'rwe' : '__Host-rwe';
  function session(req) {
    const c = (req.cookie || '').split(/;\s*/).find(c => c.startsWith(cookieName + '=')); if (!c) return { role: 'public' };
    const x = db.get('SELECT * FROM sessions WHERE hash=? AND expires>?', sha(c.slice(cookieName.length + 1)), ms()); if (!x) return { role: 'public' };
    if (x.email) { const u = db.get('SELECT role FROM users WHERE email=?', x.email); return u ? { role: u.role, name: x.email } : { role: 'public' }; }
    const l = S.leases.find(l => l.id === x.lease); return l && S.open.tenants && (l.status !== 'ended' || RWE.balance(S, l.id, today()) > 0) ? { role: 'tenant', leaseId: l.id, name: l.name } : { role: 'public' };
  }
  function start(res, who, days) {
    const t = crypto.randomBytes(32).toString('base64url'); db.run('INSERT INTO sessions VALUES(?,?,?,?)', sha(t), who.email || null, who.lease || null, ms() + days * DAY);
    (res.cookie = `${cookieName}=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.round(days * 86400)}${insecure ? '' : '; Secure'}`);
  }
  const digits = p => String(p || '').replace(/\D/g, '').slice(-10), dummy = crypto.randomBytes(16).toString('hex');
  function login(b, ip, res) {
    limit('login:' + ip, 20, 15); const bad = m => { throw Object.assign(new Error(m), { code: 400 }); };
    if (b.email !== undefined) {
      const email = String(b.email).trim().toLowerCase(); limit('user:' + email, 8, 15);
      const u = db.get('SELECT * FROM users WHERE email=?', email), h = scrypt(String(b.password || '').slice(0, 200), u?.salt || dummy);
      if (!u || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.hash))) bad('That email and password do not match.');
      start(res, { email }, .5); return { role: u.role, name: email };
    }
    if (!S.open.tenants) bad('Tenant sign-in is not turned on yet. Call the office.');
    const phone = digits(b.phone), code = String(b.code || '').replace(/\D/g, ''); if (phone.length < 10) bad('Enter the full phone number, with area code.');
    limit('phone:' + phone, 8, 15);
    for (const l of S.leases.filter(l => digits(l.phone) === phone)) {
      const c = db.get('SELECT * FROM codes WHERE lease=? AND expires>?', l.id, ms()); if (!c) continue;
      if (c.hash === sha(l.id + ':' + code)) { db.run('DELETE FROM codes WHERE lease=?', l.id); start(res, { lease: l.id }, 30); return { role: 'tenant', leaseId: l.id, name: l.name }; }
      if (c.tries >= 4) db.run('DELETE FROM codes WHERE lease=?', l.id); else db.run('UPDATE codes SET tries=tries+1 WHERE lease=?', l.id);
    }
    bad('That phone and code do not match. Ask the office for a new code.');
  }
  function api(url, req, res, b, ip) {
    daily(); let who = session(req);
    const state = extra => ({ ...extra, who, state: RWE.view(S, who.role, who.leaseId) });
    if (req.method === 'GET' && url === '/api/state') return state();
    const owner = () => { if (who.role !== 'owner') throw Object.assign(new Error('Only an owner can do that.'), { code: who.role === 'public' ? 401 : 403 }); };
    if (req.method === 'GET' && url === '/api/backup') { owner(); log(clock().toISOString(), who.name, 'backup', '{}'); return backup(); }
    if (req.method !== 'POST') throw Object.assign(new Error('Not found.'), { code: 404 });
    if (url === '/api/login') { who = login(b, ip, res); return state(); }
    if (url === '/api/logout') { const c = (req.cookie || '').split(/;\s*/).find(c => c.startsWith(cookieName + '=')); if (c) db.run('DELETE FROM sessions WHERE hash=?', sha(c.slice(cookieName.length + 1))); (res.cookie = `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${insecure ? '' : '; Secure'}`); who = { role: 'public' }; return state(); }
    if (url === '/api/setup') {
      limit('setup:' + ip, 10, 15); limit('setup', 50, 60);
      if (!setupCode || db.get('SELECT COUNT(*) c FROM users').c) throw new Error('This system is already set up. Sign in instead.');
      if (!crypto.timingSafeEqual(Buffer.from(sha(String(b.code || ''))), Buffer.from(sha(setupCode)))) throw new Error('That setup code is not right.');
      db.tx(() => { if (b.backup) restore(b.backup); addUser(db, String(b.email || '').trim(), 'owner', String(b.password || '')); }); load();
      who = { role: 'owner', name: String(b.email).trim().toLowerCase() }; start(res, { email: who.name }, .5); log(clock().toISOString(), who.name, 'setup', JSON.stringify({ restored: !!b.backup })); return state();
    }
    if (url === '/api/staff') {
      owner(); const email = String(b.email || '').trim().toLowerCase();
      if (b.remove) { if (email === who.name) throw new Error('You cannot remove yourself.'); db.tx(() => { db.run('DELETE FROM users WHERE email=?', email); db.run('DELETE FROM sessions WHERE email=?', email); log(clock().toISOString(), who.name, 'staff-remove', JSON.stringify({ email })); }); }
      else if (b.email) { if (email === who.name) throw new Error('That is your own account.'); db.tx(() => { addUser(db, email, b.role, String(b.password || '')); log(clock().toISOString(), who.name, 'staff-add', JSON.stringify({ email, role: b.role })); }); }
      return { staff: db.all('SELECT email, role FROM users ORDER BY email') };
    }
    if (url === '/api/code') {
      if (!['office', 'owner'].includes(who.role)) throw Object.assign(new Error('Sign in again.'), { code: 401 });
      if (!S.open.tenants) throw new Error('Turn on tenant sign-in first, on the Properties page.'); const l = S.leases.find(l => l.id === b.id); if (!l) throw new Error('Tenant not found.'); if (digits(l.phone).length < 10) throw new Error('This tenant has no full phone number on file.');
      const code = String(crypto.randomInt(1e8)).padStart(8, '0');
      db.run('INSERT INTO codes VALUES(?,?,0,?) ON CONFLICT(lease) DO UPDATE SET hash=excluded.hash,tries=0,expires=excluded.expires', l.id, sha(l.id + ':' + code), ms() + 7 * DAY);
      log(clock().toISOString(), who.name, 'code', JSON.stringify({ id: l.id })); return { code, name: l.name };
    }
    if (url === '/api/act') {
      const need = Object.hasOwn(RWE.ACTIONS, b.name) && RWE.ACTIONS[b.name][0]; if (!need) throw new Error('Unknown action.');
      if (who.role === 'public' && need !== 'public') throw Object.assign(new Error('Sign in again.'), { code: 401 });
      if (!['office', 'owner'].includes(who.role)) limit((who.leaseId || 'pub:' + ip), who.leaseId ? 60 : 10, 60);
      const args = b.args && typeof b.args === 'object' ? b.args : {}, note = b.name === 'import' ? { rows: String(args.csv).split('\n').length, sha256: sha(String(args.csv)) } : args;
      const result = change(who.name || 'public', b.name, note, () => RWE.run(S, b.name, args, { role: who.role, leaseId: who.leaseId, today: today() }));
      return state({ result: result ?? null });
    }
    throw Object.assign(new Error('Not found.'), { code: 404 });
  }
  const csp = `default-src 'none'; script-src ${scripts.map(s => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`).join(' ')}; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
  // One request in, one answer out. req: { method, url, cookie, origin, host, type, body, ip }
  const MAX = 3e7;
  function handle(req) {
    const url = req.url.split('?')[0], h = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }, res = {};
    if (!insecure) h['Strict-Transport-Security'] = 'max-age=31536000';
    const json = (status, x) => { if (res.cookie) h['Set-Cookie'] = res.cookie; return { status, headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify(x) }; };
    if (!url.startsWith('/api/')) return url === '/' && ['GET', 'HEAD'].includes(req.method) ? { status: 200, headers: { ...h, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp }, body: html } : { status: 404, headers: h, body: 'Not found' };
    try {
      let b = {};
      if (req.method === 'POST') {
        let from = ''; try { from = new URL(req.origin).host; } catch {}
        if (from !== req.host || !/^application\/json/.test(req.type || '')) return json(403, { error: 'Request blocked.' });
        if (req.body.length > (url === '/api/setup' ? MAX : 2e6)) return json(413, { error: 'That file is too big.' });
        try { b = JSON.parse(req.body); } catch {} if (!b || typeof b !== 'object') b = {};
      }
      return json(200, api(url, req, res, b, req.ip));
    } catch (e) {
      if (e.code && typeof e.code !== 'number' || e instanceof TypeError || e instanceof RangeError || /SQLITE/i.test(e.message)) { console.error(e); return json(500, { error: 'Something went wrong. Nothing was saved.' }); }
      res.cookie = ''; return json(e.code || 400, { error: e.message });
    }
  }
  // A full copy of the records and the activity log. Passwords and sign-ins are left out on purpose.
  const backup = () => ({ kind: 'rwe-backup', v: 1, on: clock().toISOString(), rows: db.all('SELECT coll,id,n,json FROM rows ORDER BY coll,n'), audit: db.all('SELECT n,at,who,action,args FROM audit ORDER BY n') });
  function restore(x) {
    if (x?.kind !== 'rwe-backup' || x.v !== 1 || !Array.isArray(x.rows) || !Array.isArray(x.audit)) throw new Error('That is not a backup file from this system.');
    if (S.units.length || S.leases.length) throw new Error('A backup can only be loaded into an empty system.');
    db.run('DELETE FROM rows'); db.run('DELETE FROM audit');
    for (const r of x.rows) { if (![...COLL, 'meta'].includes(r.coll)) throw new Error('That backup file is damaged.'); JSON.parse(r.json); db.run('INSERT INTO rows VALUES(?,?,?,?)', r.coll, r.id, r.n, r.json); }
    for (const a of x.audit) db.run('INSERT INTO audit VALUES(?,?,?,?,?)', a.n, a.at, a.who, a.action, a.args);
  }
  return { handle, daily, backup, today, state: () => S };
}
module.exports = { create, addUser, SCHEMA };
