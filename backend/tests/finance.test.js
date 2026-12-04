// Finance dashboard: the fee maths (pure functions) and the endpoints behind it. The API tests use
// the demo accounts from `npm run seed`, and put back everything they change (schedule, payments,
// reminders) so they leave the development database as they found it.
require('dotenv').config();
const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/config/db');
const fee = require('../src/services/feeStanding');

const PASSWORD = 'Demo@2026';
const login = async (email) => {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  return agent;
};
const FINANCE = 'susan.kariuki@githuraiprimary.ac.ke';

describe('fee maths', () => {
  const schedule = [{ dueDate: '2026-05-18', percent: 40 }, { dueDate: '2026-07-27', percent: 100 }];

  test('weeks start on Monday', () => {
    expect(fee.mondayOf('2026-10-19')).toBe('2026-10-19'); // a Monday
    expect(fee.mondayOf('2026-10-21')).toBe('2026-10-19');
    expect(fee.mondayOf('2026-10-25')).toBe('2026-10-19'); // a Sunday belongs to the week before
  });

  test('term progress: not started, running, ended', () => {
    expect(fee.termProgress('2026-05-04', '2026-10-02', '2026-04-30')).toMatchObject({ status: 'upcoming', elapsedPct: 0 });
    const mid = fee.termProgress('2026-05-04', '2026-05-13', '2026-05-08'); // day 5 of 10
    expect(mid).toMatchObject({ status: 'running', dayNumber: 5, totalDays: 10, elapsedPct: 50 });
    expect(fee.termProgress('2026-05-04', '2026-10-02', '2026-10-19')).toMatchObject({ status: 'ended', elapsedPct: 100 });
  });

  test('a learner who is behind the schedule: collected + due + overdue = required', () => {
    const s = fee.computeStanding({ required: 4400, paid: 400 }, schedule, '2026-06-01');
    expect(s).toMatchObject({ collected: 400, balance: 4000, overdue: 1360, due: 2640, overdueSince: '2026-05-18' });
    expect(s.collected + s.due + s.overdue).toBeCloseTo(4400, 2);
  });

  test('after the final deadline the whole balance is overdue', () => {
    const s = fee.computeStanding({ required: 4400, paid: 2000 }, schedule, '2026-08-01');
    expect(s).toMatchObject({ overdue: 2400, due: 0, overdueSince: '2026-07-27' });
  });

  test('a learner who is up to date has nothing overdue', () => {
    const s = fee.computeStanding({ required: 4400, paid: 1800 }, schedule, '2026-06-01'); // 40% of 4400 = 1760
    expect(s.overdue).toBe(0);
    expect(s.due).toBe(2600);
  });

  test('overpayment is not counted as extra collected', () => {
    const s = fee.computeStanding({ required: 1000, paid: 1300 }, schedule, '2026-08-01');
    expect(s).toMatchObject({ collected: 1000, overpaid: 300, balance: 0, overdue: 0, due: 0 });
  });

  test('with no schedule nothing is overdue — it is all just due', () => {
    const s = fee.computeStanding({ required: 4400, paid: 400 }, [], '2026-09-01');
    expect(s).toMatchObject({ overdue: 0, due: 4000, overdueSince: null });
  });

  test('schedule validation: order, rising percentages, last one must be 100', () => {
    expect(fee.validateSchedule(schedule)).toBeNull();
    expect(fee.validateSchedule([])).toBeNull();
    expect(fee.validateSchedule([{ dueDate: '2026-05-18', percent: 40 }])).toMatch(/100%/);
    expect(fee.validateSchedule([{ dueDate: '2026-07-27', percent: 50 }, { dueDate: '2026-05-18', percent: 100 }])).toMatch(/order/);
    expect(fee.validateSchedule([{ dueDate: '2026-05-18', percent: 60 }, { dueDate: '2026-07-27', percent: 60 }])).toMatch(/higher/);
    expect(fee.normalizeSchedule([{ dueDate: 'not-a-date', percent: 50 }])).toEqual([]);
    expect(fee.normalizeSchedule([{ dueDate: '2026-13-45', percent: 50 }, { dueDate: '2026-02-30', percent: 100 }])).toEqual([]); // impossible dates are dropped, not a crash
    expect(fee.isDateString('2026-13-45')).toBe(false);
    expect(fee.isDateString('2026-02-28')).toBe(true);
  });

  test('classes sort PP1, PP2, Grade 1 ... Grade 6', () => {
    const names = ['Grade 6 Blue', 'PP2', 'Grade 1', 'PP1', 'Grade 10'];
    const sorted = [...names].sort((a, b) => fee.gradeRank(a, a) - fee.gradeRank(b, b));
    expect(sorted).toEqual(['PP1', 'PP2', 'Grade 1', 'Grade 6 Blue', 'Grade 10']);
  });

  test('weekly series fills the quiet weeks with zero and marks the current week', () => {
    const rows = [{ weekStart: '2026-05-04', total: 1000 }, { weekStart: '2026-05-18', total: 500 }];
    const out = fee.weeklySeries(rows, '2026-05-04', '2026-06-30', '2026-05-20');
    expect(out.map((w) => [w.weekStart, w.total])).toEqual([['2026-05-04', 1000], ['2026-05-11', 0], ['2026-05-18', 500]]);
    expect(out.find((w) => w.isCurrent).weekStart).toBe('2026-05-18');
    expect(fee.weeklySeries([], '2026-09-01', '2026-12-01', '2026-08-01')).toEqual([]); // term not started
  });

  test('Kenyan phone numbers become WhatsApp numbers', () => {
    expect(fee.toWhatsAppNumber('0712 345 678')).toBe('254712345678');
    expect(fee.toWhatsAppNumber('+254 712 345 678')).toBe('254712345678');
    expect(fee.toWhatsAppNumber('712345678')).toBe('254712345678');
    expect(fee.toWhatsAppNumber('0112345678')).toBe('254112345678');
    expect(fee.toWhatsAppNumber('12345')).toBeNull();
    expect(fee.toWhatsAppNumber(null)).toBeNull();
  });

  test('dashboard totals add up: collected + due + overdue = billed, and classes sort in grade order', () => {
    const students = [
      { id: 'a', fullName: 'A', admissionNumber: '1', classId: 2, className: 'Grade 1', gradeLevel: 'Grade 1', required: 1000, paid: 1000 },
      { id: 'b', fullName: 'B', admissionNumber: '2', classId: 1, className: 'PP1', gradeLevel: 'PP1', required: 1000, paid: 200 },
      { id: 'c', fullName: 'C', admissionNumber: '3', classId: 1, className: 'PP1', gradeLevel: 'PP1', required: 1000, paid: 0 },
    ];
    const d = fee.buildDashboard({
      term: { id: 1, name: 'Term 2', startDate: '2026-05-04', endDate: '2026-10-02' },
      today: '2026-06-01', students, schedule: [{ dueDate: '2026-05-18', percent: 50 }, { dueDate: '2026-07-27', percent: 100 }],
      cash: { today: 0, week: 0, balance: 800 }, weeklyRows: [], latestPayments: [],
      expenseRows: [{ category: 'Supplies', total: 300 }, { category: 'Salaries', total: 100 }], lastReminders: new Map(),
    });
    expect(d.billing.billed).toBe(3000);
    expect(d.billing.collected + d.billing.due + d.billing.overdue).toBeCloseTo(3000, 2);
    expect(d.billing.overdue).toBe(800); // B: 500-200 = 300, C: 500
    expect(d.figures).toMatchObject({ spentThisTerm: 400, balanceOnHand: 800, pupilsWithBalances: 2, pupilsOverdue: 2 });
    expect(d.byClass.map((c) => c.name)).toEqual(['PP1', 'Grade 1']);
    expect(d.byClass[0]).toMatchObject({ billed: 2000, collected: 200, pct: 10 });
    expect(d.overdue[0].fullName).toBe('C'); // largest overdue first
    expect(d.spending.categories[0]).toMatchObject({ category: 'Supplies', pct: 75 });
  });
});

describe('finance dashboard API', () => {
  let termId, originalSchedule, amani, createdPaymentId;

  beforeAll(async () => {
    const t = await pool.query('SELECT id, fee_schedule FROM terms WHERE is_current = true LIMIT 1');
    termId = t.rows[0].id;
    originalSchedule = t.rows[0].fee_schedule;
    amani = (await pool.query(`SELECT id FROM students WHERE admission_number = 'GPS-2021-0342'`)).rows[0].id;
    await pool.query('UPDATE terms SET fee_schedule = NULL WHERE id = $1', [termId]);
    await pool.query('DELETE FROM fee_reminders WHERE student_id = $1', [amani]);
  });
  afterAll(async () => {
    await pool.query('UPDATE terms SET fee_schedule = $2 WHERE id = $1', [termId, originalSchedule ? JSON.stringify(originalSchedule) : null]);
    await pool.query('DELETE FROM fee_reminders WHERE student_id = $1', [amani]);
    if (createdPaymentId) await pool.query('DELETE FROM fee_payments WHERE id = $1', [createdPaymentId]);
    await pool.end();
  });

  test('only finance and admin staff can open it', async () => {
    expect((await request(app).get('/api/finance/dashboard')).status).toBe(401);
    const teacher = await login('otieno.odhiambo@githuraiprimary.ac.ke');
    expect((await teacher.get('/api/finance/dashboard')).status).toBe(403);
    const parent = await login('njeri.kamau@example.com');
    expect((await parent.get('/api/finance/dashboard')).status).toBe(403);
    expect((await parent.put('/api/finance/schedule').send({ termId, milestones: [] })).status).toBe(403);
    expect((await parent.post('/api/finance/reminders').send({ studentId: amani })).status).toBe(403);
  });

  test('returns every section, and the totals add up', async () => {
    const finance = await login(FINANCE);
    const res = await finance.get('/api/finance/dashboard');
    expect(res.status).toBe(200);
    const d = res.body;
    expect(Object.keys(d)).toEqual(expect.arrayContaining(['term', 'asOf', 'progress', 'billing', 'figures', 'weekly', 'byClass', 'latestPayments', 'overdue', 'spending']));
    expect(d.billing.billed).toBeGreaterThan(0);
    expect(d.billing.collected + d.billing.due + d.billing.overdue).toBeCloseTo(d.billing.billed, 2);
    expect(d.schedule).toBeNull();            // none set yet…
    expect(d.billing.overdue).toBe(0);        // …so nothing counts as overdue
    expect(d.figures.pupilsWithBalances).toBeGreaterThan(0);
  });

  test('payment schedule: bad ones are refused with a clear message, a good one is saved and used', async () => {
    const finance = await login(FINANCE);
    const bad = await finance.put('/api/finance/schedule').send({ termId, milestones: [{ dueDate: '2026-05-18', percent: 40 }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toMatch(/100%/);

    const good = await finance.put('/api/finance/schedule').send({ termId, milestones: [{ dueDate: '2026-05-18', percent: 100 }] });
    expect(good.status).toBe(200);
    const d = (await finance.get('/api/finance/dashboard')).body;
    expect(d.schedule).toEqual([{ dueDate: '2026-05-18', percent: 100 }]);
    expect(d.billing.overdue).toBeGreaterThan(0);
    expect(d.overdue.some((o) => o.fullName === 'Amani Kamau')).toBe(true);
  });

  test('send reminder: recorded once a day, parent sees it, nobody without an overdue balance is reminded', async () => {
    const finance = await login(FINANCE);
    await finance.put('/api/finance/schedule').send({ termId, milestones: [{ dueDate: '2026-05-18', percent: 100 }] });

    const first = await finance.post('/api/finance/reminders').send({ studentId: amani });
    expect(first.status).toBe(201);
    expect(first.body.message).toMatch(/Amani Kamau/);
    expect(first.body.message).toMatch(/overdue/);
    expect(Array.isArray(first.body.parents)).toBe(true);

    const again = await finance.post('/api/finance/reminders').send({ studentId: amani });
    expect(again.status).toBe(409);

    const dash = (await finance.get('/api/finance/dashboard')).body;
    expect(dash.overdue.find((o) => o.fullName === 'Amani Kamau').remindedToday).toBe(true);

    const faith = (await pool.query(`SELECT id FROM students WHERE admission_number = 'GPS-2023-0119'`)).rows[0].id; // fully paid
    const none = await finance.post('/api/finance/reminders').send({ studentId: faith });
    expect(none.status).toBe(422);

    const parent = await login('njeri.kamau@example.com');
    const bal = await parent.get(`/api/students/${amani}/fees/balance?termId=${termId}`);
    expect(bal.body.reminders).toHaveLength(1);
    expect(bal.body.reminders[0].message).toMatch(/overdue/);
  });

  test('a payment records how it was paid and shows in the latest payments', async () => {
    const finance = await login(FINANCE);
    const paid = await finance.post('/api/fees/payments').send({ studentId: amani, termId, amount: 1, method: 'cash', reference: 'TEST-RECEIPT' });
    expect(paid.status).toBe(201);
    createdPaymentId = paid.body.payment.id;
    expect(paid.body.payment.method).toBe('cash');

    const d = (await finance.get('/api/finance/dashboard')).body;
    expect(d.latestPayments[0]).toMatchObject({ method: 'cash', reference: 'TEST-RECEIPT', studentName: 'Amani Kamau' });
    expect(d.figures.receivedToday).toBeGreaterThanOrEqual(1);

    const badMethod = await finance.post('/api/fees/payments').send({ studentId: amani, termId, amount: 1, method: 'bitcoin' });
    expect(badMethod.status).toBe(422);
  });

  test('the schedule can be cleared again', async () => {
    const finance = await login(FINANCE);
    expect((await finance.put('/api/finance/schedule').send({ termId, milestones: [] })).status).toBe(200);
    expect((await finance.get('/api/finance/dashboard')).body.schedule).toBeNull();
  });
});
