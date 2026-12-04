// The cash book: every payment into the school's account (fees and other income) and out of it (expenses),
// in one list with a running balance. These tests create entries tagged TEST-CB and remove them afterwards,
// and put back the opening balance exactly as they found it.
require('dotenv').config();
const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/config/db');
const { todayAtSchool } = require('../src/services/feeStanding');

const PASSWORD = 'Demo@2026';
const login = async (email) => { const a = request.agent(app); await a.post('/api/auth/login').send({ email, password: PASSWORD }); return a; };
const STAMP = Date.now();
const REF = (n) => `TEST-CB-${STAMP}-${n}`;
const DAY = '2026-06-15';                       // inside the seeded Term 2
let finance, head, teacher, parent, studentId, termId, originalOpening;

const signed = (e) => (e.direction === 'in' ? e.amount : -e.amount);
const book = async (qs = '') => (await finance.get(`/api/finance/cashbook?${qs}`)).body;

beforeAll(async () => {
  finance = await login('susan.kariuki@githuraiprimary.ac.ke');
  head = await login('grace.wanjiru@githuraiprimary.ac.ke');
  teacher = await login('otieno.odhiambo@githuraiprimary.ac.ke');
  parent = await login('njeri.kamau@example.com');
  studentId = (await pool.query(`SELECT id FROM students WHERE admission_number = 'GPS-2021-0342'`)).rows[0].id;
  termId = (await pool.query('SELECT id FROM terms WHERE is_current = true LIMIT 1')).rows[0].id;
  originalOpening = (await pool.query(`SELECT value FROM school_settings WHERE key = 'opening_balance'`)).rows[0];
});
afterAll(async () => {
  await pool.query(`DELETE FROM fee_payments WHERE reference LIKE 'TEST-CB-%'`);
  await pool.query(`DELETE FROM other_income WHERE reference LIKE 'TEST-CB-%'`);
  await pool.query(`DELETE FROM expenses WHERE reference LIKE 'TEST-CB-%'`);
  await pool.query(`DELETE FROM school_settings WHERE key = 'opening_balance'`);
  if (originalOpening) await pool.query(`INSERT INTO school_settings (key, value) VALUES ('opening_balance', $1)`, [JSON.stringify(originalOpening.value)]);
  await pool.end();
});

describe('recording money in and out', () => {
  test('other income (capitation, donations...) is recorded with how it was paid and who paid it, and filed under the right term', async () => {
    const res = await finance.post('/api/finance/income').send({
      category: 'Government capitation', amount: 25000, receivedOn: DAY, method: 'bank', reference: REF(1), receivedFrom: 'Ministry of Education', description: 'Term 2 capitation',
    });
    expect(res.status).toBe(201);
    expect(res.body.income).toMatchObject({ category: 'Government capitation', method: 'bank', reference: REF(1), received_from: 'Ministry of Education', term_id: termId });
    expect(Number(res.body.income.amount)).toBe(25000);
    expect((await head.post('/api/finance/income').send({ category: 'Donation or sponsorship', amount: 500, receivedOn: DAY, method: 'cash', reference: REF(2) })).status).toBe(201); // the head teacher can too
  });

  test('a cheque is a payment method like any other, on fees, income and expenses', async () => {
    const inc = await finance.post('/api/finance/income').send({ category: 'Donation or sponsorship', amount: 1200, receivedOn: DAY, method: 'cheque', reference: REF(8), receivedFrom: 'Parish' });
    expect(inc.status).toBe(201);
    const exp = await finance.post('/api/finance/expenses').send({ category: 'Maintenance', amount: 900, expenseDate: DAY, method: 'cheque', reference: REF(10), paidTo: 'Builder' });
    expect(exp.status).toBe(201);
    const b = await book(`from=${DAY}&to=${DAY}&method=cheque&q=TEST-CB-${STAMP}`);
    expect(b.entries.map((e) => e.reference).sort()).toEqual([REF(10), REF(8)].sort());
    expect(b.totals.byMethod.cheque).toMatchObject({ in: 1200, out: 900 });
    await pool.query('DELETE FROM other_income WHERE reference = $1', [REF(8)]); // removed again so the later counts stay simple
    await pool.query('DELETE FROM expenses WHERE reference = $1', [REF(10)]);
  });

  test('an expense records how it was paid and to whom; the method defaults to "other" if not said', async () => {
    const res = await finance.post('/api/finance/expenses').send({ category: 'Utilities', amount: 3200, expenseDate: DAY, method: 'mpesa', reference: REF(3), paidTo: 'Kenya Power', description: 'Electricity' });
    expect(res.status).toBe(201);
    expect(res.body.expense).toMatchObject({ method: 'mpesa', reference: REF(3), paid_to: 'Kenya Power', term_id: termId });
    const bare = await finance.post('/api/finance/expenses').send({ category: 'Supplies', amount: 100, expenseDate: DAY, reference: REF(4) });
    expect(bare.body.expense.method).toBe('other');
  });

  test('bad entries are refused with a clear reason, and only finance staff and administrators can record anything', async () => {
    const good = { category: 'Donation or sponsorship', amount: 100, method: 'cash', reference: REF(9) };
    expect((await finance.post('/api/finance/income').send({ ...good, method: 'bitcoin' })).status).toBe(422);
    expect((await finance.post('/api/finance/income').send({ ...good, amount: -5 })).status).toBe(422);
    expect((await finance.post('/api/finance/income').send({ ...good, amount: 0 })).status).toBe(422);
    expect((await finance.post('/api/finance/income').send({ ...good, receivedOn: '2026-13-45' })).status).toBe(422);
    expect((await finance.post('/api/finance/income').send({ ...good, method: undefined })).status).toBe(422);   // how it was paid is required
    expect((await finance.post('/api/finance/expenses').send({ category: 'Supplies', amount: 10, expenseDate: 'tomorrow' })).status).toBe(422);
    for (const who of [teacher, parent]) {
      expect((await who.post('/api/finance/income').send(good)).status).toBe(403);
      expect((await who.get('/api/finance/cashbook')).status).toBe(403);
      expect((await who.get('/api/finance/cashbook/export')).status).toBe(403);
      expect((await who.put('/api/finance/opening-balance').send({ amount: 1, asOf: DAY })).status).toBe(403);
    }
    expect((await request(app).get('/api/finance/cashbook')).status).toBe(401);
  });

  test('entries cannot be edited or deleted through the API: the book only ever grows', async () => {
    const id = (await pool.query(`SELECT id FROM other_income WHERE reference = $1`, [REF(1)])).rows[0].id;
    for (const method of ['put', 'patch', 'delete']) expect((await finance[method](`/api/finance/income/${id}`).send({})).status).toBe(404);
    expect((await finance.delete(`/api/finance/expenses/${id}`)).status).toBe(404);
  });
});

describe('the cash book', () => {
  beforeAll(async () => {
    const paid = await finance.post('/api/fees/payments').send({ studentId, termId, amount: 4000, paidOn: DAY, method: 'mpesa', reference: REF(5) });
    expect(paid.status).toBe(201);
  });

  test('shows fees, other income and expenses together, with money in and money out told apart', async () => {
    const b = await book(`from=${DAY}&to=${DAY}&q=TEST-CB-${STAMP}`);
    expect(b.entries).toHaveLength(5);
    const byRef = Object.fromEntries(b.entries.map((e) => [e.reference, e]));
    expect(byRef[REF(1)]).toMatchObject({ kind: 'income', direction: 'in', amount: 25000, method: 'bank', party: 'Ministry of Education', category: 'Government capitation' });
    expect(byRef[REF(5)]).toMatchObject({ kind: 'fee', direction: 'in', amount: 4000, method: 'mpesa', party: 'Amani Kamau', category: 'School fees' });
    expect(byRef[REF(3)]).toMatchObject({ kind: 'expense', direction: 'out', amount: 3200, method: 'mpesa', party: 'Kenya Power', category: 'Utilities' });
    expect(b.totals).toMatchObject({ moneyIn: 29500, moneyOut: 3300, net: 26200, count: 5 });
    expect(b.totals.byMethod).toMatchObject({ bank: { in: 25000, out: 0 }, mpesa: { in: 4000, out: 3200 }, cash: { in: 500, out: 0 } });
  });

  test('every row carries the true account balance: each one differs from the one before by exactly its own amount', async () => {
    await finance.put('/api/finance/opening-balance').send({ amount: 10000, asOf: '2026-01-01' });
    const b = await book('pageSize=200');                      // newest first
    expect(b.entries.length).toBeGreaterThan(5);
    for (let i = 0; i < b.entries.length - 1; i++) {
      expect(b.entries[i].balance).not.toBeNull();
      expect(Math.round((b.entries[i].balance - b.entries[i + 1].balance) * 100) / 100).toBe(Math.round(signed(b.entries[i]) * 100) / 100);
    }
  });

  test('the balance now is the opening balance plus everything in, minus everything out, from the opening date to today', async () => {
    await finance.put('/api/finance/opening-balance').send({ amount: 10000, asOf: '2026-01-01' });
    const today = todayAtSchool();
    const net = (await pool.query(
      `SELECT (SELECT COALESCE(SUM(amount),0) FROM fee_payments WHERE paid_on >= '2026-01-01' AND paid_on <= $1)
            + (SELECT COALESCE(SUM(amount),0) FROM other_income WHERE received_on >= '2026-01-01' AND received_on <= $1)
            - (SELECT COALESCE(SUM(amount),0) FROM expenses WHERE expense_date >= '2026-01-01' AND expense_date <= $1) AS net`, [today])).rows[0].net;
    const b = await book();
    expect(b.balanceNow).toBeCloseTo(10000 + Number(net), 2);
    expect(b.opening).toMatchObject({ amount: 10000, asOf: '2026-01-01', set: true });
  });

  test('entries from before the opening balance date are listed but not counted in the balance', async () => {
    // something paid in five days before the opening balance date
    expect((await finance.post('/api/finance/income').send({ category: 'Donation or sponsorship', amount: 800, receivedOn: '2026-06-10', method: 'cash', reference: REF(7) })).status).toBe(201);
    await finance.put('/api/finance/opening-balance').send({ amount: 5000, asOf: DAY });
    const b = await book('from=2026-05-01&to=2026-06-30&pageSize=200');
    const early = b.entries.filter((e) => e.date < DAY);
    const counted = b.entries.filter((e) => e.date >= DAY);
    expect(early.length).toBeGreaterThan(0);
    for (const e of early) { expect(e.beforeOpening).toBe(true); expect(e.balance).toBeNull(); }
    for (const e of counted) { expect(e.beforeOpening).toBe(false); expect(e.balance).not.toBeNull(); }
    await pool.query('DELETE FROM other_income WHERE reference = $1', [REF(7)]); // this test's own entry, removed so later counts stay simple
  });

  test('filters: money in or out, type, how it was paid, category, a date range, and a search', async () => {
    const tag = `q=TEST-CB-${STAMP}`;
    expect((await book(`${tag}&direction=out`)).entries.every((e) => e.direction === 'out')).toBe(true);
    expect((await book(`${tag}&direction=out`)).entries).toHaveLength(2);
    expect((await book(`${tag}&kind=income`)).entries).toHaveLength(2);
    expect((await book(`${tag}&kind=fee`)).entries).toHaveLength(1);
    expect((await book(`${tag}&method=cash`)).entries).toHaveLength(1);
    expect((await book(`${tag}&category=Utilities`)).entries).toHaveLength(1);
    expect((await book(`${tag}&from=2026-06-16`)).entries).toHaveLength(0);
    expect((await book('q=Kenya%20Power')).entries.some((e) => e.reference === REF(3))).toBe(true);
    expect((await book('q=Ministry')).entries.some((e) => e.reference === REF(1))).toBe(true);
    expect((await book('q=100%25')).entries.every((e) => /100%/.test(`${e.party}${e.reference}${e.description}${e.category}`))).toBe(true); // % is searched for literally
  });

  test('a bad filter is a clear 422, not a crash', async () => {
    for (const qs of ['direction=sideways', 'kind=gift', 'method=bitcoin', 'from=yesterday', 'from=2026-07-01&to=2026-06-01']) {
      expect((await finance.get(`/api/finance/cashbook?${qs}`)).status).toBe(422);
    }
  });

  test('long books are paged', async () => {
    const all = await book(`q=TEST-CB-${STAMP}&pageSize=2&page=1`);
    expect(all.entries).toHaveLength(2);
    expect(all.totalEntries).toBe(5);
    const third = await book(`q=TEST-CB-${STAMP}&pageSize=2&page=3`);
    expect(third.entries).toHaveLength(1);
    const ids = new Set([...all.entries, ...(await book(`q=TEST-CB-${STAMP}&pageSize=2&page=2`)).entries, ...third.entries].map((e) => `${e.kind}${e.id}`));
    expect(ids.size).toBe(5); // no entry repeated or skipped
  });

  test('the book downloads as an Excel file, and the download is recorded', async () => {
    const res = await finance.get(`/api/finance/cashbook/export?q=TEST-CB-${STAMP}`).buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/spreadsheetml/);
    expect(res.headers['content-disposition']).toMatch(/Cash-Book-\d{4}-\d{2}-\d{2}\.xlsx/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.slice(0, 2).toString()).toBe('PK');                    // a real .xlsx (a zip file)
    const logged = await pool.query(`SELECT 1 FROM audit_logs WHERE action = 'cashbook.export' AND created_at > now() - interval '1 minute' LIMIT 1`);
    expect(logged.rows).toHaveLength(1);
  });
});

describe('opening balance', () => {
  test('can be set, read and cleared, and bad values are refused', async () => {
    expect((await finance.put('/api/finance/opening-balance').send({ amount: 12345.5, asOf: '2026-01-01', note: 'Bank statement 31 Dec' })).status).toBe(200);
    expect((await finance.get('/api/finance/opening-balance')).body.opening).toMatchObject({ amount: 12345.5, asOf: '2026-01-01', note: 'Bank statement 31 Dec', set: true });
    expect((await finance.put('/api/finance/opening-balance').send({ amount: 'lots', asOf: '2026-01-01' })).status).toBe(422);
    expect((await finance.put('/api/finance/opening-balance').send({ amount: 1, asOf: 'January' })).status).toBe(422);
    expect((await finance.put('/api/finance/opening-balance').send({ amount: 1 })).status).toBe(422);
    const cleared = await finance.delete('/api/finance/opening-balance');
    expect(cleared.body.opening).toMatchObject({ amount: 0, asOf: null, set: false });
  });
});

describe('the finance dashboard agrees with the cash book', () => {
  test('"received today" includes other income, and "balance on hand" is the real account balance', async () => {
    await finance.put('/api/finance/opening-balance').send({ amount: 2000, asOf: '2026-01-01' });
    const before = (await finance.get('/api/finance/dashboard')).body;
    const res = await finance.post('/api/finance/income').send({ category: 'Hire of facilities', amount: 777, method: 'cash', reference: REF(6) }); // dated today
    expect(res.status).toBe(201);
    const after = (await finance.get('/api/finance/dashboard')).body;
    expect(after.figures.receivedToday - before.figures.receivedToday).toBeCloseTo(777, 2);
    expect(after.figures.receivedThisWeek - before.figures.receivedThisWeek).toBeCloseTo(777, 2);
    expect(after.figures.balanceOnHand - before.figures.balanceOnHand).toBeCloseTo(777, 2);
    expect(after.figures.openingBalanceSet).toBe(true);
    expect(after.figures.balanceOnHand).toBeCloseTo((await book()).balanceNow, 2);
    expect(res.body.income.term_id === null || typeof res.body.income.term_id === 'number').toBe(true);
  });
});
