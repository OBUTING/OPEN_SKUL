// Fills the finance dashboard with believable DEMO data so you can see how it looks and works:
// extra classes (PP1 to Grade 6), learners, fee payments spread over the term (M-Pesa, bank and
// cash), expenses, a payment schedule, and a couple of reminders.
//
//   npm run seed:finance-demo               add the demo data
//   npm run seed:finance-demo -- --remove   take it all out again
//
// Everything it creates is recognisable: learners have admission numbers starting "DEMO-" and
// expenses start with "[demo]", so --remove deletes exactly those (plus their payments and
// reminders). Run `npm run seed` first. Never run this against a real school's database.
require('dotenv').config();
const { withTransaction, pool } = require('../src/config/db');
const { todayAtSchool, addDays, mondayOf, daysBetween, computeStanding, buildReminderMessage } = require('../src/services/feeStanding');

const REMOVE = process.argv.includes('--remove');
const FORCE = process.argv.includes('--force');

// A small deterministic random generator, so the demo looks the same every time it is made.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GRADES = ['PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6'];
const FIRST = ['Brian', 'Faith', 'Kevin', 'Mercy', 'Ian', 'Gloria', 'Dennis', 'Joy', 'Collins', 'Purity', 'Allan', 'Esther', 'Victor', 'Lilian', 'Samuel', 'Naomi', 'Felix', 'Grace', 'Eric', 'Ruth', 'Peter', 'Sharon', 'Moses', 'Winnie'];
const LAST = ['Otieno', 'Wanjiku', 'Mwangi', 'Achieng', 'Kamau', 'Njeri', 'Odhiambo', 'Wambui', 'Kiprop', 'Chebet', 'Mutua', 'Akinyi', 'Njoroge', 'Wairimu', 'Barasa', 'Naliaka', 'Omondi', 'Atieno', 'Karanja', 'Muthoni'];
const EXPENSES = [
  ['Salaries', 'Support staff wages', 0.30], ['Salaries', 'Casual workers', 0.08],
  ['Feeding Programme', 'Maize and beans', 0.12], ['Feeding Programme', 'Cooking gas and firewood', 0.05],
  ['Supplies', 'Exercise books and chalk', 0.07], ['Supplies', 'Cleaning materials', 0.04],
  ['Utilities', 'Electricity', 0.04], ['Utilities', 'Water bill', 0.03],
  ['Maintenance', 'Repair of classroom doors', 0.06], ['Maintenance', 'Latrine repairs', 0.05],
  ['Transport', 'Sports day bus hire', 0.05], ['Other', 'Printing and photocopying', 0.03],
];

const pick = (r, items, weights) => {
  const x = r() * weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < items.length; i++) { acc += weights[i]; if (x <= acc) return items[i]; }
  return items[items.length - 1];
};
const code = (r, n, chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789') => Array.from({ length: n }, () => chars[Math.floor(r() * chars.length)]).join('');

async function removeDemo(c) {
  const del = await c.query(`DELETE FROM students WHERE admission_number LIKE 'DEMO-%'`); // payments + reminders cascade
  const exp = await c.query(`DELETE FROM expenses WHERE description LIKE '[demo]%'`);
  const marker = (await c.query(`SELECT value FROM school_settings WHERE key = 'finance_demo'`)).rows[0];
  if (marker && marker.value.scheduleSetOnTerm) await c.query('UPDATE terms SET fee_schedule = NULL WHERE id = $1', [marker.value.scheduleSetOnTerm]);
  await c.query(`DELETE FROM school_settings WHERE key = 'finance_demo'`);
  console.log(`Removed ${del.rowCount} demo learners (with their payments and reminders) and ${exp.rowCount} demo expenses.`);
}

async function addDemo(c) {
  const term = (await c.query(`SELECT id, name, academic_year_id, start_date::text AS start_date, end_date::text AS end_date, fee_schedule FROM terms WHERE is_current = true LIMIT 1`)).rows[0];
  if (!term) throw new Error('No current term. Run `npm run seed` first.');
  const staff = (await c.query(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name IN ('finance_office_staff','head_teacher') AND u.is_active ORDER BY r.name = 'finance_office_staff' DESC LIMIT 1`)).rows[0];
  if (!staff) throw new Error('No finance or head teacher account found. Run `npm run seed` first.');
  const existing = (await c.query(`SELECT COUNT(*)::int AS n FROM students WHERE admission_number LIKE 'DEMO-%'`)).rows[0].n;
  if (existing) { console.log(`Demo data is already there (${existing} demo learners). Run with --remove first to start again.`); return; }

  const r = rng(2026);
  const today = todayAtSchool();
  const lastDay = today < term.end_date ? today : term.end_date;
  const span = Math.max(daysBetween(term.start_date, lastDay), 1);

  // 1. Classes: make sure every grade from PP1 to Grade 6 has at least one class.
  const classRows = (await c.query('SELECT id, name, grade_level FROM classes WHERE academic_year_id = $1', [term.academic_year_id])).rows;
  for (const g of GRADES) {
    if (!classRows.some((x) => x.grade_level === g)) {
      const made = (await c.query(`INSERT INTO classes (name, grade_level, academic_year_id) VALUES ($1,$1,$2) RETURNING id, name, grade_level`, [g, term.academic_year_id])).rows[0];
      classRows.push(made);
    }
  }
  const classes = classRows.filter((x) => GRADES.includes(x.grade_level));

  // 2. Fees: give any class that has none for this term a fee structure.
  for (const cl of classes) {
    const has = (await c.query('SELECT 1 FROM fee_structures WHERE class_id = $1 AND term_id = $2 LIMIT 1', [cl.id, term.id])).rows[0];
    if (has) continue;
    const pp = cl.grade_level.startsWith('PP'), upper = /Grade [456]/.test(cl.grade_level);
    for (const [cat, amt] of [['Lunch programme', 2500], ['Activity & co-curricular fee', pp ? 500 : upper ? 900 : 700], ['Learning materials levy', pp ? 600 : upper ? 1000 : 800]]) {
      await c.query('INSERT INTO fee_structures (class_id, term_id, category, amount) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [cl.id, term.id, cat, amt]);
    }
  }

  // 3. Learners
  const learners = [];
  for (const cl of classes) {
    const required = Number((await c.query('SELECT COALESCE(SUM(amount),0) AS t FROM fee_structures WHERE class_id = $1 AND term_id = $2', [cl.id, term.id])).rows[0].t);
    const count = 7 + Math.floor(r() * 5);
    for (let i = 1; i <= count; i++) {
      const name = `${FIRST[Math.floor(r() * FIRST.length)]} ${LAST[Math.floor(r() * LAST.length)]}`;
      const id = (await c.query(
        `INSERT INTO students (admission_number, full_name, class_id, birth_certificate_no) VALUES ($1,$2,$3,$4) RETURNING id`,
        [`DEMO-${cl.id}-${String(i).padStart(2, '0')}`, name, cl.id, `BC-DEMO-${cl.id}-${i}`]
      )).rows[0].id;
      learners.push({ id, name, classId: cl.id, grade: cl.grade_level, required, paid: 0 });
    }
  }

  // 4. Payments, front-loaded towards the start of the term, a few of them late.
  const pay = async (l, amount, date) => {
    const method = pick(r, ['mpesa', 'bank', 'cash'], [0.62, 0.2, 0.18]);
    const ref = method === 'mpesa' ? `MPESA-${code(r, 10)}` : method === 'bank' ? `BNK-${code(r, 6, '0123456789')}` : `RCT-${code(r, 4, '0123456789')}`;
    await c.query(
      `INSERT INTO fee_payments (student_id, term_id, amount, paid_on, reference, method, recorded_by) VALUES ($1,$2,$3,$4::date,$5,$6,$7)`,
      [l.id, term.id, amount, date, ref, method, staff.id]
    );
    l.paid += amount;
  };
  const when = () => addDays(term.start_date, Math.floor(span * Math.pow(r(), 1.7)));
  for (const l of learners) {
    const kind = r();
    if (l.required === 0 || kind > 0.75) continue;                       // 25% have paid nothing
    const target = kind < 0.18 ? 1 : kind < 0.48 ? 0.6 + r() * 0.3 : 0.25 + r() * 0.25;
    const total = Math.round((l.required * target) / 100) * 100;
    const parts = total >= 2000 && r() > 0.45 ? 2 : 1;
    for (let p = 0; p < parts; p++) await pay(l, p === parts - 1 ? total - l.paid : Math.round((total * (0.4 + r() * 0.2)) / 100) * 100, when());
  }
  // a few top-ups this week (two of them today) so "received today / this week" have something to show
  const owing = learners.filter((l) => l.paid < l.required);
  for (let i = 0; i < Math.min(7, owing.length); i++) {
    const l = owing[i * 3 % owing.length];
    if (l.paid >= l.required) continue;
    const day = i < 2 ? today : addDays(mondayOf(today), Math.floor(r() * Math.max(daysBetween(mondayOf(today), today), 1)));
    await pay(l, Math.max(Math.round(((l.required - l.paid) * (0.3 + r() * 0.4)) / 100) * 100, 100), day);
  }

  // 5. Expenses, scaled so spending is a realistic share of what has come in
  const collected = learners.reduce((s, l) => s + l.paid, 0);
  const budget = collected * 0.6;
  for (const [category, what, share] of EXPENSES) {
    const amount = Math.max(Math.round((budget * share) / 0.92 / 100) * 100, 500);
    await c.query(
      `INSERT INTO expenses (category, description, amount, expense_date, term_id, recorded_by) VALUES ($1,$2,$3,$4::date,$5,$6)`,
      [category, `[demo] ${what}`, amount, when(), term.id, staff.id]
    );
  }

  // 6. A payment schedule, unless the school has already set one
  let scheduleSetOnTerm = null;
  if (!term.fee_schedule) {
    const len = daysBetween(term.start_date, term.end_date);
    const schedule = [[0.1, 40], [0.4, 75], [0.7, 100]].map(([f, pct]) => ({ dueDate: addDays(term.start_date, Math.round(len * f)), percent: pct }));
    await c.query('UPDATE terms SET fee_schedule = $2 WHERE id = $1', [term.id, JSON.stringify(schedule)]);
    term.fee_schedule = schedule;
    scheduleSetOnTerm = term.id;
  }
  await c.query(
    `INSERT INTO school_settings (key, value, updated_by) VALUES ('finance_demo', $1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ scheduleSetOnTerm }), staff.id]
  );

  // 7. Two reminders already sent a couple of days ago
  const { normalizeSchedule } = require('../src/services/feeStanding');
  const schedule = normalizeSchedule(term.fee_schedule);
  let sent = 0;
  for (const l of learners.filter((x) => x.paid === 0 && x.required > 0)) {
    if (sent >= 2) break;
    const st = computeStanding(l, schedule, today);
    if (st.overdue <= 0) continue;
    const message = buildReminderMessage({ schoolName: 'the school', studentName: l.name, admissionNumber: 'DEMO', termName: term.name, overdue: st.overdue, balance: st.balance });
    await c.query(
      `INSERT INTO fee_reminders (student_id, term_id, amount, message, sent_by, created_at) VALUES ($1,$2,$3,$4,$5, now() - interval '2 days')`,
      [l.id, term.id, st.overdue, message, staff.id]
    );
    sent++;
  }

  console.log(`Demo data added to ${term.name}: ${classes.length} classes, ${learners.length} learners, KES ${collected.toLocaleString()} in payments.`);
  console.log('Open the Finance portal (susan.kariuki@githuraiprimary.ac.ke / Demo@2026) and look at the Overview.');
  console.log('Remove it later with:  npm run seed:finance-demo -- --remove');
}

async function main() {
  if ((process.env.APP_ENV || '').toLowerCase() === 'production' && !FORCE) {
    console.error('Refusing to add demo data when APP_ENV=production. (Use --force only if you are sure.)');
    process.exit(1);
  }
  await withTransaction((c) => (REMOVE ? removeDemo(c) : addDemo(c)));
  await pool.end();
}

main().catch((err) => { console.error('Failed:', err.message); process.exit(1); });
