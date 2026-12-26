// Run: node --test roger-white-enterprises/core.test.js
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const m = { exports: {} };
new Function('module', html.match(/<script id="core">([\s\S]*?)<\/script>/)[1])(m);
const R = m.exports;
const base = (over = {}) => ({ v: 1, seq: 0, rules: { grace: 5, lateFee: 5000 }, units: [{ id: 'u', listed: true }], entries: [], apps: [], jobs: [], bills: [], shows: [], log: [], house: { limit: 20000, notes: [] }, vendors: [{ trade: 'Plumbing', name: 'P', fee: 9500 }, { trade: 'Heating and air', name: 'H', fee: 25000 }],
  leases: [{ id: 'l', unitId: 'u', name: 'Ann Lee', rent: 80000, deposit: 80000, start: '2026-01-01', end: '2026-12-31', status: 'active', ...over }] });

test('late fee posts on the 6th, once, however often it runs', () => {
  const s = base();
  R.assess(s, '2026-01-05'); assert.equal(R.balance(s, 'l', '2026-01-05'), 80000);
  R.assess(s, '2026-01-06'); R.assess(s, '2026-01-06'); assert.equal(R.balance(s, 'l', '2026-01-06'), 85000);
});
test('paying on the 5th avoids the fee', () => {
  const s = base(); R.pay(s, 'l', 80000, 'cash', '2026-01-05'); R.assess(s, '2026-01-20'); assert.equal(R.balance(s, 'l', '2026-01-20'), 0);
});
test('an unpaid late fee does not cause another late fee', () => {
  const s = base(); R.pay(s, 'l', 80000, 'cash', '2026-01-10'); R.pay(s, 'l', 80000, 'cash', '2026-02-01'); R.assess(s, '2026-02-20');
  assert.equal(R.balance(s, 'l', '2026-02-20'), 5000); assert.equal(R.daysLate(s, 'l', '2026-02-20'), 0);
});
test('changing rules does not rewrite the past', () => {
  const s = base(); R.pay(s, 'l', 80000, 'cash', '2026-01-04'); R.assess(s, '2026-01-20'); s.rules.grace = 1; R.assess(s, '2026-01-21');
  assert.equal(R.balance(s, 'l', '2026-01-21'), 0);
});
test('waived fee stays waived; returned payment is owed again', () => {
  const s = base(); R.assess(s, '2026-01-10'); s.entries.find(e => e.type === 'late').waived = true; const p = R.pay(s, 'l', 80000, 'ach', '2026-01-10');
  R.assess(s, '2026-01-12'); assert.equal(R.balance(s, 'l', '2026-01-12'), 0);
  p.returned = true; assert.equal(R.balance(s, 'l', '2026-01-12'), 80000); assert.equal(R.daysLate(s, 'l', '2026-01-12'), 11);
});
test('mid-month move-in is prorated, then full rent on the 1st', () => {
  const s = base({ start: '2026-04-16' }); R.assess(s, '2026-05-01');
  assert.deepEqual(s.entries.filter(e => e.type === 'rent').map(e => [e.date, e.amount]), [['2026-04-16', 40000], ['2026-05-01', 80000]]);
});
test('days late count from the oldest unpaid rent; stages', () => {
  const s = base(); R.assess(s, '2026-04-05'); assert.equal(R.daysLate(s, 'l', '2026-04-05'), 94); assert.equal(R.stage(s, 'l', '2026-04-05').text, '90+ days late');
});
test('application to signed lease, with future start not charged early', () => {
  const s = base(); s.leases = []; s.apps.push({ id: 'a', unitId: 'u', name: 'Bo Ray', status: 'new' });
  const l = R.approve(s, 'a', { start: '2026-03-01', rent: 70000, deposit: 50000 });
  assert.equal(R.vacant(s).length, 0); assert.throws(() => R.approve(s, 'a', { start: '2026-03-01', rent: 1, deposit: 0 }));
  assert.throws(() => R.sign(s, l.id, 'Someone Else', '2026-02-20')); R.sign(s, l.id, 'bo ray', '2026-02-20');
  assert.equal(l.end, '2027-02-28'); assert.equal(R.balance(s, l.id, '2026-02-20'), 50000);
  R.assess(s, '2026-03-01'); assert.equal(R.balance(s, l.id, '2026-03-01'), 120000);
});
test('processing cost and bad amounts', () => {
  assert.equal(R.cost(75000, 'ach'), 500); assert.equal(R.cost(75000, 'card'), 2205); assert.equal(R.cost(50000, 'ach'), 400);
  assert.throws(() => R.pay(base(), 'l', NaN, 'ach', '2026-01-01'));
});
test('sample data works on any day of the year', () => {
  for (let i = 0; i < 400; i++) { const d = R.addDays('2026-01-01', i), s = R.seed(d); assert.equal(R.vacant(s).length, 3); for (const l of s.leases) assert.ok(Number.isInteger(R.balance(s, l.id, d))); assert.equal(R.balance(s, s.leases[0].id, d), 0); }
});

test('assistant sorts messages and leaves money decisions to people', () => {
  const cases = { 'I smell gas in the kitchen': 'danger', 'There is smoke coming from the outlet': 'danger', 'my smoke detector is beeping and broken': 'repair', "I can\u2019t pay until Friday": 'office', 'Can you waive the late fee?': 'office',
    'the toilet is clogged': 'repair', 'How much do I owe?': 'balance', 'When does my lease end?': 'lease', 'How do I pay?': 'how', 'Can I paint the bedroom?': 'office' };
  for (const [q, want] of Object.entries(cases)) assert.equal(R.intent(q), want, q);
});
test('assistant answers from the ledger, logs repairs and escalates', () => {
  const s = base(); R.assess(s, '2026-01-10');
  R.ask(s, 'l', 'What is my balance?', '2026-01-10'); assert.match(s.msgs.at(-1).text, /\$850 /);
  R.ask(s, 'l', 'We have no heat', '2026-01-10'); assert.equal(s.jobs[0].urgent, true);
  const before = R.balance(s, 'l', '2026-01-10'); R.ask(s, 'l', 'please waive my late fee', '2026-01-10');
  assert.equal(R.balance(s, 'l', '2026-01-10'), before);
  assert.deepEqual(R.drafts(s, '2026-01-10').map(d => d.kind), ['Tenant question', 'Rent reminder']);
});
test('drafts send only on a decision, and are not asked twice', () => {
  const s = base(); R.assess(s, '2026-01-10'); const d = R.drafts(s, '2026-01-10')[0]; assert.equal((s.msgs || []).length, 0);
  assert.throws(() => R.decide(s, d.key, ' ', '2026-01-10')); R.decide(s, d.key, d.text, '2026-01-10');
  assert.equal(s.msgs.length, 1); assert.equal(R.drafts(s, '2026-01-11').length, 0); assert.throws(() => R.decide(s, d.key, 'x', '2026-01-11'));
});

test('repairs: books inside the limit, asks above it', () => {
  const s = base(), D = '2026-01-02', j = R.newJob(s, 'l', 'Sink leaking', '', false, D); assert.equal(j.status, 'booked');
  assert.equal(R.newJob(s, 'l', 'No heat', '', true, D).status, 'open');
  assert.equal(R.quote(s, j.id, 20000, D).wait, 0); R.quote(s, j.id, 42000, D);
  let d = R.drafts(s, D).find(d => d.act === 'quote'); R.decide(s, d.key, null, D); assert.equal(j.approved, 20000);
  R.quote(s, j.id, 42000, D); d = R.drafts(s, D).find(d => d.act === 'quote'); assert.ok(d, 'same price can be asked again'); R.decide(s, d.key, '', D); assert.equal(j.approved, 42000);
});
test('bills: holds repeats and overcharges', () => {
  const s = base(), D = '2026-01-02', j = R.newJob(s, 'l', 'Sink leaking', '', false, D);
  assert.equal(R.bill(s, j.id, 'INV-007', 15000, D).status, 'ok'); assert.match(R.bill(s, j.id, '7', 15000, D).why, /repeat/); assert.match(R.bill(s, j.id, '8', 30000, D).why, /only/);
  const d = R.drafts(s, D).filter(d => d.act === 'bill'); assert.equal(d.length, 2); R.decide(s, d[0].key, null, D); assert.equal(s.bills[1].status, 'rejected');
});
test('danger never sends a contractor by itself', () => { const s = base(); R.ask(s, 'l', 'I smell gas by the sink', '2026-01-02'); assert.equal(s.jobs[0].status, 'open'); });
test('showings: weekdays only, no double booking', () => {
  const s = base(); assert.equal(R.slots(s, '2026-01-10').length, 0); R.show(s, 'u', 'A', '1', '2026-01-12', '1:00 PM', '2026-01-02');
  assert.throws(() => R.show(s, 'u2', 'B', '2', '2026-01-12', '1:00 PM', '2026-01-02')); assert.throws(() => R.show(s, 'u', 'B', '2', '2026-01-02', '1:00 PM', '2026-01-02'));
});
test('instructions: only clear ones change behaviour', () => {
  const s = base(); R.tell(s, 'Ask me about anything over $1,300'); assert.equal(s.house.limit, 130000); R.tell(s, 'Use Smith & Sons for plumbing'); assert.equal(s.vendors[0].name, 'Smith & Sons');
  R.tell(s, "Don't use Bad Co for plumbing"); R.tell(s, 'Tina pays 900 in cash'); assert.equal(s.vendors[0].name, 'Smith & Sons'); assert.equal(s.house.limit, 130000); assert.equal(s.house.notes.length, 2);
});
