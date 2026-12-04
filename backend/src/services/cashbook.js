// The cash book: everything paid INTO the school's account (fees and other income) and OUT of it
// (expenses), read together in date order with a running balance.
//
// Nothing here is stored twice. It is a view over fee_payments, other_income and expenses, so it can never
// disagree with them. The opening balance (what was in the account when the school started using the system)
// is the one extra figure, kept in school_settings.
const { query } = require('../config/db');
const AppError = require('../utils/AppError');

const METHODS = ['mpesa', 'bank', 'cash', 'cheque', 'other'];
const KINDS = ['fee', 'income', 'expense'];
const INCOME_CATEGORIES = ['Government capitation', 'Donation or sponsorship', 'Hire of facilities', 'Sale of items', 'Other'];
const OPENING_KEY = 'opening_balance';

// Every entry as one row. `method` is tidied so older rows (blank, or "manual") group under "other".
const LEDGER_UNION = `
  SELECT 'fee'::text AS kind, fp.id::text AS id, fp.paid_on AS date, 'in'::text AS direction, fp.amount::float8 AS amount,
         CASE WHEN fp.method IN ('mpesa','bank','cash','cheque') THEN fp.method ELSE 'other' END AS method,
         fp.reference, s.full_name AS party, 'School fees'::text AS category, COALESCE(c.name, '') AS description,
         fp.recorded_by, fp.created_at
  FROM fee_payments fp JOIN students s ON s.id = fp.student_id LEFT JOIN classes c ON c.id = s.class_id
  UNION ALL
  SELECT 'income', i.id::text, i.received_on, 'in', i.amount::float8,
         CASE WHEN i.method IN ('mpesa','bank','cash','cheque') THEN i.method ELSE 'other' END,
         i.reference, i.received_from, i.category, i.description, i.recorded_by, i.created_at
  FROM other_income i
  UNION ALL
  SELECT 'expense', e.id::text, e.expense_date, 'out', e.amount::float8,
         CASE WHEN e.method IN ('mpesa','bank','cash','cheque') THEN e.method ELSE 'other' END,
         e.reference, e.paid_to, e.category, e.description, e.recorded_by, e.created_at
  FROM expenses e`;

// $1 = the date the opening balance is "as at" (or null). Entries before it are listed but not counted in the
// balance, because the opening balance already includes them.
const RUNNING_CTE = `
  WITH ledger AS (${LEDGER_UNION}),
  running AS (
    SELECT l.*, u.full_name AS recorded_by_name,
           SUM(CASE WHEN $1::date IS NOT NULL AND l.date < $1::date THEN 0
                    WHEN l.direction = 'in' THEN l.amount ELSE -l.amount END)
             OVER (ORDER BY l.date, l.created_at, l.kind, l.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running
    FROM ledger l JOIN users u ON u.id = l.recorded_by
  )`;

const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// Turns the filters into SQL conditions. `start` is the number of the first free $ placeholder.
function buildFilter(filters, start) {
  const where = [];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${start + params.length - 1}`)); };
  if (filters.from) add('date >= ?::date', filters.from);
  if (filters.to) add('date <= ?::date', filters.to);
  if (filters.direction) add('direction = ?', filters.direction);
  if (filters.kind) add('kind = ?', filters.kind);
  if (filters.method) add('method = ?', filters.method);
  if (filters.category) add('category = ?', filters.category);
  if (filters.q) {
    params.push(`%${likeEscape(filters.q)}%`);
    const p = `$${start + params.length - 1}`;
    where.push(`(COALESCE(party,'') ILIKE ${p} OR COALESCE(reference,'') ILIKE ${p} OR COALESCE(description,'') ILIKE ${p} OR category ILIKE ${p})`);
  }
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

async function getOpening(db = { query }) {
  const { rows } = await db.query('SELECT value, updated_at FROM school_settings WHERE key = $1', [OPENING_KEY]);
  const v = rows[0] ? rows[0].value : null;
  return v
    ? { amount: Number(v.amount) || 0, asOf: v.asOf || null, note: v.note || '', updatedAt: rows[0].updated_at, set: true }
    : { amount: 0, asOf: null, note: '', updatedAt: null, set: false };
}

async function setOpening(db, { amount, asOf, note, userId }) {
  await db.query(
    `INSERT INTO school_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [OPENING_KEY, JSON.stringify({ amount, asOf, note: note || '' }), userId]);
}
async function clearOpening(db) { await db.query('DELETE FROM school_settings WHERE key = $1', [OPENING_KEY]); }

// One page of the book, newest first, each row with the true account balance after it.
async function queryLedger(db, opening, filters, { limit = null, offset = 0, newestFirst = true } = {}) {
  const { where, params } = buildFilter(filters, 3);
  const dir = newestFirst ? 'DESC' : 'ASC';
  const { rows } = await db.query(
    `${RUNNING_CTE}
     SELECT kind, id, date::text AS date, direction, amount, method, reference, party, category, description,
            recorded_by_name, created_at,
            COALESCE(date < $1::date, false) AS before_opening,
            CASE WHEN COALESCE(date < $1::date, false) THEN NULL ELSE ROUND(($2::float8 + running)::numeric, 2)::float8 END AS balance,
            COUNT(*) OVER()::int AS total_rows
     FROM running ${where}
     ORDER BY date ${dir}, created_at ${dir}, kind ${dir}, id ${dir}
     ${limit == null ? '' : `LIMIT ${Number(limit)} OFFSET ${Number(offset)}`}`,
    [opening.asOf, opening.amount, ...params]);
  return rows;
}

// Totals over whatever the filters select (money in, money out, and each by how it was paid).
async function ledgerTotals(db, opening, filters) {
  const { where, params } = buildFilter(filters, 2);
  const { rows } = await db.query(
    `${RUNNING_CTE}
     SELECT direction, method, ROUND(SUM(amount)::numeric, 2)::float8 AS total, COUNT(*)::int AS n FROM running ${where} GROUP BY direction, method`,
    [opening.asOf, ...params]);
  const byMethod = Object.fromEntries(METHODS.map((m) => [m, { in: 0, out: 0 }]));
  let moneyIn = 0, moneyOut = 0, count = 0;
  for (const r of rows) {
    byMethod[r.method][r.direction] = r.total;
    if (r.direction === 'in') moneyIn += r.total; else moneyOut += r.total;
    count += r.n;
  }
  const round = (n) => Math.round(n * 100) / 100;
  return { moneyIn: round(moneyIn), moneyOut: round(moneyOut), net: round(moneyIn - moneyOut), count, byMethod };
}

// What is in the account today: the opening balance plus everything paid in, minus everything paid out,
// counting entries from the opening date up to today.
async function balanceNow(db, opening, today) {
  const { rows } = await db.query(
    `WITH ledger AS (${LEDGER_UNION})
     SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)::float8 AS net
     FROM ledger WHERE ($1::date IS NULL OR date >= $1::date) AND date <= $2::date`,
    [opening.asOf, today]);
  return Math.round((opening.amount + rows[0].net) * 100) / 100;
}

// The term a date falls in, so a new entry can be filed under it without anyone choosing.
async function termForDate(db, date) {
  const { rows } = await db.query('SELECT id FROM terms WHERE start_date <= $1::date AND end_date >= $1::date ORDER BY start_date DESC LIMIT 1', [date]);
  return rows[0] ? rows[0].id : null;
}

// Reads and checks the ?filters on the cash book, so a bad one is a clear 422 and not a database error.
function parseFilters(q) {
  const { isDateString } = require('./feeStanding');
  const f = {};
  const bad = (m) => { throw new AppError(m, 422, 'VALIDATION_ERROR'); };
  for (const k of ['from', 'to']) {
    if (q[k]) { if (!isDateString(q[k])) bad(`"${k}" must be a date like 2026-10-27.`); f[k] = q[k]; }
  }
  if (f.from && f.to && f.from > f.to) bad('"from" must not be after "to".');
  if (q.direction) { if (!['in', 'out'].includes(q.direction)) bad('"direction" must be in or out.'); f.direction = q.direction; }
  if (q.kind) { if (!KINDS.includes(q.kind)) bad(`"kind" must be one of ${KINDS.join(', ')}.`); f.kind = q.kind; }
  if (q.method) { if (!METHODS.includes(q.method)) bad(`"method" must be one of ${METHODS.join(', ')}.`); f.method = q.method; }
  if (q.category) f.category = String(q.category).slice(0, 60);
  if (q.q) f.q = String(q.q).trim().slice(0, 80);
  return f;
}

module.exports = {
  METHODS, KINDS, INCOME_CATEGORIES, getOpening, setOpening, clearOpening,
  queryLedger, ledgerTotals, balanceNow, termForDate, parseFilters,
};
