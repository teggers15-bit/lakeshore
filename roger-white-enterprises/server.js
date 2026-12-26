// Runs the rental system on any computer with Node 22.13 or newer. No packages needed.
//   node server.js add-user EMAIL owner|office     (password from RWE_PASSWORD or typed in)
//   node server.js
// Settings: PORT, HOST, RWE_DB, RWE_TZ, TRUST_PROXY=1 behind an HTTPS proxy, RWE_INSECURE=1 only for local testing.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), { DatabaseSync } = require('node:sqlite');
const { create, addUser, SCHEMA } = require('./app.js');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const mod = { exports: {} }; new Function('module', html.match(/<script id="core">([\s\S]*?)<\/script>/)[1])(mod);

function open(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
  const d = new DatabaseSync(file); fs.chmodSync(file, 0o600); d.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000');
  const run = (q, ...a) => d.prepare(q).run(...a); SCHEMA.forEach(q => run(q));
  return { run, all: (q, ...a) => d.prepare(q).all(...a), get: (q, ...a) => d.prepare(q).get(...a), close: () => d.close(),
    tx(fn) { d.exec('BEGIN IMMEDIATE'); try { fn(); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; } } };
}
function start({ file, trustProxy = false, ...opts }) {
  const db = open(file), app = create({ db, html, RWE: mod.exports, ...opts });
  const server = http.createServer((q, res) => {
    const chunks = []; let size = 0; q.on('data', c => { size += c.length; if (size <= 3e7) chunks.push(c); });
    q.on('end', () => {
      if (size > 3e7) { res.writeHead(413); return res.end(); }
      const h = q.headers, r = app.handle({ method: q.method, url: q.url, cookie: h.cookie, origin: h.origin, host: h.host, type: h['content-type'], body: Buffer.concat(chunks).toString(), ip: trustProxy ? String(h['x-forwarded-for'] || '').split(',').at(-1).trim() : q.socket.remoteAddress });
      res.writeHead(r.status, r.headers); res.end(r.body);
    });
  });
  return { ...app, db, server };
}
module.exports = { start, open, addUser };

if (require.main === module) (async () => {
  const file = process.env.RWE_DB || path.join(__dirname, 'data', 'rwe.db'), [cmd, email, role] = process.argv.slice(2);
  if (cmd === 'add-user') {
    let pw = process.env.RWE_PASSWORD;
    if (!pw) { const rl = require('node:readline/promises').createInterface({ input: process.stdin, output: process.stdout }); pw = await rl.question('Password (12 or more characters, shown as you type): '); rl.close(); }
    addUser(open(file), email || '', role, pw); return console.log(`Saved ${email} as ${role}.`);
  }
  if (cmd) throw new Error('Unknown command: ' + cmd);
  const app = start({ file, tz: process.env.RWE_TZ, insecure: process.env.RWE_INSECURE === '1', trustProxy: process.env.TRUST_PROXY === '1' });
  const chores = () => { try {
    app.daily(); const dir = path.join(path.dirname(file), 'backups'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, `rwe-${app.today()}.json`), JSON.stringify(app.backup()), { mode: 0o600 });
    fs.readdirSync(dir).filter(f => /^rwe-.*\.json$/.test(f)).sort().slice(0, -30).forEach(f => fs.unlinkSync(path.join(dir, f)));
  } catch (e) { console.error('Daily work failed:', e); } };
  chores(); setInterval(chores, 36e5);
  const port = +process.env.PORT || 8080, host = process.env.HOST || '127.0.0.1'; app.server.listen(port, host, () => console.log(`Running on http://${host}:${port}`));
})().catch(e => { console.error(e.message); process.exit(1); });
