// Run: node --test roger-white-enterprises/server.test.js
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const { start, addUser } = require('./server.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rwe-')), file = path.join(dir, 'd', 't.db'); let app, base, now = new Date('2026-12-10T18:00:00Z');
const boot = async () => { app = start({ file, insecure: true, setupCode: 'let-me-in', clock: () => now }); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + app.server.address().port; };
const client = () => { let cookie = ''; return async (p, body, h = {}) => { const r = await fetch(base + '/api/' + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, ...h }, body: JSON.stringify(body) } : { headers: { Cookie: cookie } }); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; return { status: r.status, ...(await r.json()) }; }; };
const act = (c, name, args = {}) => c('act', { name, args });
const owner = client(), staff = client(), tenant = client(), pub = client();
const sheet = `property,unit,type,beds,baths,rent,tenant,phone,email,lease start,lease end,deposit,unpaid rent,owed since
"Pine, North",1,Apartment,2,1,"$1,000",Ann Lee,601-555-0101,,3/1/2020,,500,"1,000",12/1/2026
"Pine, North",2,House,3,2,900,Bo Ray,601-555-0102,,,,,,
"Pine, North",3,Apartment,1,1,700,,,,,,,,`;
before(async () => { await boot(); addUser(app.db, 'Owner@example.com', 'owner', 'correct horse battery'); addUser(app.db, 'staff@example.com', 'office', 'correct horse staple'); });
after(() => { app.server.close(); fs.rmSync(dir, { recursive: true }); });

test('sign-in, wrong password, cross-site posts', async () => {
  assert.equal((await owner('login', { email: 'owner@example.com', password: 'nope' })).status, 400);
  assert.equal((await owner('login', { email: 'owner@example.com', password: 'correct horse battery' })).who.role, 'owner');
  assert.equal((await staff('login', { email: 'staff@example.com', password: 'correct horse staple' })).who.role, 'office');
  assert.equal((await owner('act', { name: 'rules', args: { grace: 9, fee: 1 } }, { Origin: 'https://evil.example' })).status, 403);
  assert.throws(() => addUser(app.db, 'a@b.co', 'owner', 'short'));
});
test('import checks first, is all or nothing, and does not bill old rent', async () => {
  const bad = await act(owner, 'import', { csv: sheet + '\nX,1,Castle,1,1,abc,,,,,,,,' }); assert.match(bad.result.errors[0], /^Row 5/); assert.equal(bad.state.units.length, 0);
  assert.equal((await act(staff, 'import', { csv: sheet })).status, 403);
  assert.deepEqual((await act(owner, 'import', { csv: sheet, dry: true })).result, { units: 3, tenants: 2, owed: 100000, errors: [] });
  const ok = await act(owner, 'import', { csv: sheet }); assert.equal(ok.state.units.length, 3); assert.equal(ok.state.entries.length, 1); assert.equal(ok.state.units[0].place, 'Pine, North');
  assert.equal((await act(owner, 'import', { csv: sheet })).result.errors.length, 3);
});
test('public sees only open units and cannot do office work', async () => {
  const s = (await pub('state')).state; assert.deepEqual(s.units.map(u => u.label), ['3']); assert.equal(s.leases.length + s.entries.length + s.vendors.length, 0);
  assert.equal((await act(pub, 'record', { id: 'x1', amount: '1', method: 'cash', date: '2026-12-10' })).status, 401);
  assert.equal((await act(pub, 'constructor')).status, 400);
  assert.match((await act(pub, 'showing', { id: s.units[0].id, name: 'Zed', phone: '1', date: '2026-12-14', time: '1:00 PM' })).error, /not turned on/);
  const some = (await owner('state')).state.leases[0]; assert.match((await owner('code', { id: some.id })).error, /Turn on tenant/); assert.equal((await act(staff, 'open', { apply: 'on' })).status, 403);
  await act(owner, 'open', { apply: 'on', tenants: 'on' });
  assert.equal((await act(pub, 'showing', { id: s.units[0].id, name: 'Zed', phone: '1', date: '2026-12-14', time: '1:00 PM' })).status, 200);
  assert.deepEqual((await pub('state')).state.shows, [{ date: '2026-12-14', time: '1:00 PM' }]);
});
test('tenant gets a one-time code and only their own records', async () => {
  const ls = (await owner('state')).state.leases, ann = ls[0], bo = ls[1], { code } = await staff('code', { id: ann.id });
  assert.equal((await tenant('code', { id: ann.id })).status, 401);
  assert.equal((await tenant('login', { phone: '6015550102', code })).status, 400);
  const r = await tenant('login', { phone: '(601) 555-0101', code }); assert.equal(r.who.role, 'tenant'); assert.deepEqual(r.state.leases.map(l => l.name), ['Ann Lee']);
  assert.equal((await client()('login', { phone: '6015550101', code })).status, 400);
  await act(tenant, 'ask', { id: bo.id, text: 'How much do I owe?' }); const s = (await owner('state')).state; assert.ok(s.msgs.length && s.msgs.every(m => m.leaseId === ann.id)); assert.match(s.msgs.at(-1).text, /\$1,000/);
  assert.equal((await act(tenant, 'pay', { amount: '1000', method: 'card' })).status, 403); assert.equal((await act(tenant, 'waive', { id: 'x' })).status, 403);
});
test('wrong codes run out', async () => {
  const bo = (await owner('state')).state.leases[1], { code } = await owner('code', { id: bo.id }), c = client();
  for (let i = 0; i < 5; i++) await c('login', { phone: '6015550102', code: '1' }); assert.equal((await c('login', { phone: '6015550102', code })).status, 400);
});
test('repairs never claim a call was made; staff cannot approve over the limit', async () => {
  await act(staff, 'vendor', { trade: 'Plumbing', name: 'P Co', phone: '601-555-0199', fee: '90' }); await act(tenant, 'ask', { text: 'the sink is leaking' });
  let s = (await owner('state')).state, j = s.jobs[0]; assert.equal(j.status, 'open'); assert.match(s.msgs.at(-1).text, /office will line up/);
  await act(staff, 'book', { id: j.id }); assert.equal((await act(staff, 'quote', { id: j.id, amount: '500' })).result, false); assert.equal((await act(staff, 'quote', { id: j.id, amount: '500.01' })).result, true);
  const key = `quote:${j.id}:1`; assert.match((await act(staff, 'decide', { key })).error, /Only an owner/); assert.equal((await act(owner, 'decide', { key })).status, 200);
  assert.equal((await tenant('state')).state.jobs[0].approved, undefined);
});
test('failed actions change nothing; payments and audit survive a restart; rent bills on the 1st', async () => {
  const ann = (await owner('state')).state.leases[0]; assert.equal((await act(staff, 'record', { id: ann.id, amount: '-5', method: 'cash', date: '2026-12-10' })).status, 400);
  assert.equal((await act(staff, 'record', { id: ann.id, amount: '1000', method: 'check', date: '2026-12-10', ref: '101' })).status, 200);
  app.server.close(); app.db.close(); now = new Date('2027-01-01T04:00:00Z'); await boot(); let s = (await owner('state')).state; // still Dec 31 in Mississippi
  assert.equal(s.entries.filter(e => e.memo === 'Rent').length, 0);
  now = new Date('2027-01-01T07:00:00Z'); await staff('login', { email: 'staff@example.com', password: 'correct horse staple' }); s = (await staff('state')).state; assert.equal(s.entries.filter(e => e.memo === 'Rent').length, 2);
  const a = app.db.all("SELECT who,args FROM audit WHERE action='record'"); assert.equal(a.length, 1); assert.equal(a[0].who, 'staff@example.com');
  assert.equal(s.entries.filter(e => e.type === 'late').length, 0);
});
test('owner manages staff; late fees stay off until set', async () => {
  await owner('login', { email: 'owner@example.com', password: 'correct horse battery' });
  assert.equal((await staff('staff', {})).status, 403); assert.equal((await pub('staff', {})).status, 401); assert.equal((await staff('backup')).status, 403);
  assert.equal((await owner('staff', { email: 'new@example.com', password: 'a long password', role: 'office' })).staff.length, 3);
  const n = client(); await n('login', { email: 'new@example.com', password: 'a long password' }); assert.equal((await n('state')).who.role, 'office');
  await owner('staff', { email: 'new@example.com', remove: true }); assert.equal((await n('state')).who.role, 'public');
  now = new Date('2027-01-20T18:00:00Z'); await owner('login', { email: 'owner@example.com', password: 'correct horse battery' }); assert.equal((await owner('state')).state.entries.filter(e => e.type === 'late').length, 0);
});
test('a backup restores into an empty system, once', async () => {
  const copy = await owner('backup'); delete copy.status; assert.ok(!JSON.stringify(copy).includes('correct horse')); const before = (await owner('state')).state;
  assert.match((await pub('setup', { code: 'let-me-in', email: 'x@example.com', password: 'a long password' })).error, /already set up/);
  const keep = { app, base }; app = start({ file: path.join(dir, 'e', 'n.db'), insecure: true, setupCode: 'let-me-in', clock: () => now }); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + app.server.address().port;
  const c = client(); assert.match((await c('setup', { code: 'wrong', email: 'x@example.com', password: 'a long password' })).error, /not right/);
  assert.match((await c('setup', { code: 'let-me-in', email: 'x@example.com', password: 'a long password', backup: { kind: 'other' } })).error, /not a backup/); assert.equal(app.db.get('SELECT COUNT(*) c FROM users').c, 0);
  const r = await c('setup', { code: 'let-me-in', email: 'x@example.com', password: 'a long password', backup: copy }); assert.equal(r.who.role, 'owner'); assert.deepEqual(r.state, before);
  assert.match((await c('setup', { code: 'let-me-in', email: 'y@example.com', password: 'a long password' })).error, /already set up/);
  app.server.close(); app.db.close(); ({ app, base } = keep);
});
test('turning tenant sign-in off signs tenants out', async () => {
  const { code } = await owner('code', { id: (await owner('state')).state.leases[0].id }); await tenant('login', { phone: '6015550101', code });
  assert.equal((await tenant('state')).who.role, 'tenant'); await act(owner, 'open', { apply: 'on' }); assert.equal((await tenant('state')).who.role, 'public');
});
