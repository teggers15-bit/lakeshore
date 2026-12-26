// Roger White Enterprises rental system. Needs only Node 22.13 or newer, no packages.
//   node server.js add-user EMAIL owner|office     (password from RWE_PASSWORD or typed in)
//   node server.js                                  (starts the site)
// Settings: PORT, HOST, RWE_DB, RWE_TZ, TRUST_PROXY=1 behind an HTTPS proxy, RWE_INSECURE=1 only for local testing.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?: id="\w+")?>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const mod = { exports: {} }; new Function('module', scripts[0])(mod); const RWE = mod.exports;
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const COLL = ['units', 'leases', 'entries', 'apps', 'jobs', 'bills', 'shows', 'log', 'msgs', 'vendors'], META = ['v', 'live', 'seq', 'rules', 'house', 'decided'];
const DAY = 864e5;

function open(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file); fs.chmodSync(file, 0o600);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS rows(coll TEXT, id TEXT, n INTEGER, json TEXT NOT NULL, PRIMARY KEY(coll,id));
    CREATE TABLE IF NOT EXISTS audit(n INTEGER PRIMARY KEY, at TEXT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL, args TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY, role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, email TEXT, lease TEXT, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS codes(lease TEXT PRIMARY KEY, hash TEXT NOT NULL, tries INTEGER NOT NULL, expires INTEGER NOT NULL);`);
  return db;
}
const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
function addUser(db, email, role, pw) {
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Enter a valid email.');
  if (!['owner', 'office'].includes(role)) throw new Error('Role must be owner or office.');
  if (pw.length < 12) throw new Error('Use a password of at least 12 characters.');
  const salt = crypto.randomBytes(16).toString('hex'); email = email.toLowerCase();
  db.prepare('INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(email) DO UPDATE SET role=excluded.role,salt=excluded.salt,hash=excluded.hash').run(email, role, salt, scrypt(pw, salt));
  db.prepare('DELETE FROM sessions WHERE email=?').run(email);
}

function create({ file, tz = 'America/Chicago', insecure = false, trustProxy = false, clock = () => new Date() }) {
  const db = open(file), today = () => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(clock()), ms = () => clock().getTime();
  // The whole business fits in memory (200 units is small). SQLite is the record; every change is written
  // in one transaction with its audit line before anyone is told it worked. Run only one copy of this server.
  let S, stored;
  function load() {
    S = RWE.blank(); stored = new Map();
    for (const r of db.prepare('SELECT coll,id,json FROM rows ORDER BY coll,n').all()) { stored.set(r.coll + ':' + r.id, r.json); if (r.coll === 'meta') S[r.id] = JSON.parse(r.json); else S[r.coll].push(JSON.parse(r.json)); }
  }
  const put = db.prepare('INSERT INTO rows VALUES(?,?,?,?) ON CONFLICT(coll,id) DO UPDATE SET json=excluded.json'), log = db.prepare('INSERT INTO audit(at,who,action,args) VALUES(?,?,?,?)');
  function change(who, action, args, fn) {
    try {
      const out = fn(), dirty = [];
      const see = (c, id, n, v) => { const j = JSON.stringify(v), k = c + ':' + id; if (stored.get(k) !== j) dirty.push([k, c, id, n, j]); };
      for (const k of META) see('meta', k, 0, S[k]);
      for (const c of COLL) S[c].forEach((x, i) => see(c, x.id, i, x));
      if (dirty.length) {
        db.exec('BEGIN IMMEDIATE');
        try { for (const [, ...r] of dirty) put.run(...r); log.run(clock().toISOString(), who, action, JSON.stringify(args)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
        for (const [k, , , , j] of dirty) stored.set(k, j);
      }
      return out;
    } catch (e) { load(); throw e; } // drop half-made changes
  }
  let ran = '';
  const daily = () => { const t = today(); if (ran !== t) { change('system', 'daily', { date: t }, () => RWE.assess(S, t)); db.prepare('DELETE FROM sessions WHERE expires<?').run(ms()); ran = t; } };
  load(); daily();

  const hits = new Map();
  const limit = (key, max, mins) => { const t = ms(), a = (hits.get(key) || []).filter(x => x > t - mins * 6e4); if (a.length >= max) throw Object.assign(new Error('Too many tries. Wait a few minutes.'), { code: 429 }); a.push(t); hits.set(key, a); if (hits.size > 5000) hits.clear(); };
  const cookieName = insecure ? 'rwe' : '__Host-rwe';
  function session(req) {
    const c = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(cookieName + '=')); if (!c) return { role: 'public' };
    const x = db.prepare('SELECT * FROM sessions WHERE hash=? AND expires>?').get(sha(c.slice(cookieName.length + 1)), ms()); if (!x) return { role: 'public' };
    if (x.email) { const u = db.prepare('SELECT role FROM users WHERE email=?').get(x.email); return u ? { role: u.role, name: x.email } : { role: 'public' }; }
    const l = S.leases.find(l => l.id === x.lease); return l && (l.status !== 'ended' || RWE.balance(S, l.id, today()) > 0) ? { role: 'tenant', leaseId: l.id, name: l.name } : { role: 'public' };
  }
  function start(res, who, days) {
    const t = crypto.randomBytes(32).toString('base64url'); db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(sha(t), who.email || null, who.lease || null, ms() + days * DAY);
    res.setHeader('Set-Cookie', `${cookieName}=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.round(days * 86400)}${insecure ? '' : '; Secure'}`);
  }
  const digits = p => String(p || '').replace(/\D/g, '').slice(-10), dummy = crypto.randomBytes(16).toString('hex');
  function login(b, ip, res) {
    limit('login:' + ip, 20, 15); const bad = m => { throw Object.assign(new Error(m), { code: 400 }); };
    if (b.email !== undefined) {
      const email = String(b.email).trim().toLowerCase(); limit('user:' + email, 8, 15);
      const u = db.prepare('SELECT * FROM users WHERE email=?').get(email), h = scrypt(String(b.password || '').slice(0, 200), u?.salt || dummy);
      if (!u || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.hash))) bad('That email and password do not match.');
      start(res, { email }, .5); return { role: u.role, name: email };
    }
    const phone = digits(b.phone), code = String(b.code || '').replace(/\D/g, ''); if (phone.length < 10) bad('Enter the full phone number, with area code.');
    limit('phone:' + phone, 8, 15);
    for (const l of S.leases.filter(l => digits(l.phone) === phone)) {
      const c = db.prepare('SELECT * FROM codes WHERE lease=? AND expires>?').get(l.id, ms()); if (!c) continue;
      if (c.hash === sha(l.id + ':' + code)) { db.prepare('DELETE FROM codes WHERE lease=?').run(l.id); start(res, { lease: l.id }, 30); return { role: 'tenant', leaseId: l.id, name: l.name }; }
      if (c.tries >= 4) db.prepare('DELETE FROM codes WHERE lease=?').run(l.id); else db.prepare('UPDATE codes SET tries=tries+1 WHERE lease=?').run(l.id);
    }
    bad('That phone and code do not match. Ask the office for a new code.');
  }
  function api(url, req, res, b, ip) {
    daily(); let who = session(req);
    const state = extra => ({ ...extra, who, state: RWE.view(S, who.role, who.leaseId) });
    if (req.method === 'GET' && url === '/api/state') return state();
    if (req.method !== 'POST') throw Object.assign(new Error('Not found.'), { code: 404 });
    if (url === '/api/login') { who = login(b, ip, res); return state(); }
    if (url === '/api/logout') { const c = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(cookieName + '=')); if (c) db.prepare('DELETE FROM sessions WHERE hash=?').run(sha(c.slice(cookieName.length + 1))); res.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${insecure ? '' : '; Secure'}`); who = { role: 'public' }; return state(); }
    if (url === '/api/code') {
      if (!['office', 'owner'].includes(who.role)) throw Object.assign(new Error('Sign in again.'), { code: 401 });
      const l = S.leases.find(l => l.id === b.id); if (!l) throw new Error('Tenant not found.'); if (digits(l.phone).length < 10) throw new Error('This tenant has no full phone number on file.');
      const code = String(crypto.randomInt(1e8)).padStart(8, '0');
      db.prepare('INSERT INTO codes VALUES(?,?,0,?) ON CONFLICT(lease) DO UPDATE SET hash=excluded.hash,tries=0,expires=excluded.expires').run(l.id, sha(l.id + ':' + code), ms() + 7 * DAY);
      log.run(clock().toISOString(), who.name, 'code', JSON.stringify({ id: l.id })); return { code, name: l.name };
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
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0], ip = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : req.socket.remoteAddress;
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin'); res.setHeader('Cache-Control', 'no-store'); if (!insecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const json = (code, x) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(x)); };
    if (!url.startsWith('/api/')) { if (url !== '/' || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404); return res.end('Not found'); } res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp }); return res.end(html); }
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size <= 2e6) chunks.push(c); });
    req.on('end', () => {
      try {
        if (size > 2e6) return json(413, { error: 'That file is too big.' });
        let b = {};
        if (req.method === 'POST') {
          let host = ''; try { host = new URL(req.headers.origin).host; } catch {}
          if (host !== req.headers.host || !/^application\/json/.test(req.headers['content-type'] || '')) return json(403, { error: 'Request blocked.' });
          try { b = JSON.parse(Buffer.concat(chunks)); } catch {} if (!b || typeof b !== 'object') b = {};
        }
        json(200, api(url, req, res, b, ip));
      } catch (e) {
        if (e.code && typeof e.code !== 'number' || e instanceof TypeError || e instanceof RangeError) { console.error(e); return json(500, { error: 'Something went wrong. Nothing was saved.' }); }
        json(e.code || 400, { error: e.message });
      }
    });
  });
  function backup(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const to = path.join(dir, `rwe-${today()}.db`); if (fs.existsSync(to)) return to;
    db.prepare('VACUUM INTO ?').run(to); fs.chmodSync(to, 0o600);
    fs.readdirSync(dir).filter(f => /^rwe-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -30).forEach(f => fs.unlinkSync(path.join(dir, f))); return to;
  }
  return { server, db, daily, backup, state: () => S };
}
module.exports = { create, open, addUser };

if (require.main === module) (async () => {
  const file = process.env.RWE_DB || path.join(__dirname, 'data', 'rwe.db'), [cmd, email, role] = process.argv.slice(2);
  if (cmd === 'add-user') {
    let pw = process.env.RWE_PASSWORD;
    if (!pw) { const rl = require('node:readline/promises').createInterface({ input: process.stdin, output: process.stdout }); pw = await rl.question('Password (12 or more characters, shown as you type): '); rl.close(); }
    addUser(open(file), email || '', role, pw); return console.log(`Saved ${email} as ${role}.`);
  }
  if (cmd) throw new Error('Unknown command: ' + cmd);
  const app = create({ file, tz: process.env.RWE_TZ, insecure: process.env.RWE_INSECURE === '1', trustProxy: process.env.TRUST_PROXY === '1' });
  const chores = () => { try { app.daily(); app.backup(path.join(path.dirname(file), 'backups')); } catch (e) { console.error('Daily work failed:', e); } };
  chores(); setInterval(chores, 36e5);
  const port = +process.env.PORT || 8080, host = process.env.HOST || '127.0.0.1'; app.server.listen(port, host, () => console.log(`Running on http://${host}:${port}`));
})().catch(e => { console.error(e.message); process.exit(1); });
