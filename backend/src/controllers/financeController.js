const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { getSchoolProfile } = require('../services/schoolProfile');
const cashbook = require('../services/cashbook');
const {
  TZ, todayAtSchool, mondayOf, normalizeSchedule, validateSchedule, computeStanding,
  buildDashboard, buildReminderMessage, toWhatsAppNumber,
} = require('../services/feeStanding');

const createExpense = asyncHandler(async (req, res) => {
  const { category, description, amount, expenseDate, termId, method, reference, paidTo } = req.body;
  const date = expenseDate || todayAtSchool();
  const term = termId || await cashbook.termForDate({ query }, date);   // filed under the term the date falls in
  const { rows } = await query(
    `INSERT INTO expenses (category, description, amount, expense_date, term_id, recorded_by, method, reference, paid_to)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9) RETURNING *`,
    [category, description || null, amount, date, term, req.user.id, method || 'other', reference || null, paidTo || null]
  );
  await logAction(req, { action: 'expense.create', entityType: 'expense', entityId: rows[0].id, details: { category, amount, method: method || 'other' } });
  res.status(201).json({ expense: rows[0] });
});

const listExpenses = asyncHandler(async (req, res) => {
  const { termId } = req.query;
  const params = [];
  let where = '';
  if (termId) { params.push(termId); where = 'WHERE e.term_id = $1'; }
  const { rows } = await query(
    `SELECT e.*, u.full_name AS recorded_by_name FROM expenses e
     JOIN users u ON u.id = e.recorded_by
     ${where} ORDER BY e.expense_date DESC, e.created_at DESC`,
    params
  );
  res.json({ expenses: rows });
});

// Money in (fee payments) vs money out (expenses) vs net, for a term — the finance dashboard's
// headline numbers. Defaults to the current term when none is given.
const getFinanceSummary = asyncHandler(async (req, res) => {
  let { termId } = req.query;
  if (!termId) {
    const { rows } = await query('SELECT id FROM terms WHERE is_current = true LIMIT 1');
    if (!rows[0]) throw new AppError('No current term is configured — pass termId explicitly.', 422, 'MISSING_TERM');
    termId = rows[0].id;
  }

  const [paidRow, expenseRow] = await Promise.all([
    query(`SELECT (SELECT COALESCE(SUM(amount),0) FROM fee_payments WHERE term_id = $1)
                + (SELECT COALESCE(SUM(amount),0) FROM other_income WHERE term_id = $1) AS total`, [termId]),
    query('SELECT COALESCE(SUM(amount),0) AS total FROM expenses WHERE term_id = $1', [termId]),
  ]);

  const moneyIn = Number(paidRow.rows[0].total);
  const moneyOut = Number(expenseRow.rows[0].total);

  const byCategory = await query(
    `SELECT category, COALESCE(SUM(amount),0) AS total FROM expenses WHERE term_id = $1 GROUP BY category ORDER BY total DESC`,
    [termId]
  );

  res.json({
    termId: Number(termId),
    moneyIn,
    moneyOut,
    net: Math.round((moneyIn - moneyOut) * 100) / 100,
    expensesByCategory: byCategory.rows,
  });
});

// ---- Finance dashboard ----------------------------------------------------------------------

async function resolveTermId(termId) {
  if (termId) return Number(termId);
  const { rows } = await query('SELECT id FROM terms WHERE is_current = true LIMIT 1');
  if (!rows[0]) throw new AppError('No current term is configured — pass termId explicitly.', 422, 'MISSING_TERM');
  return rows[0].id;
}

// One row per active learner: what their class is billed for the term and what they have paid.
const studentRowsSql = (extraWhere = '') => `
  SELECT s.id, s.full_name, s.admission_number, s.class_id, c.name AS class_name, c.grade_level,
         COALESCE(fs.required, 0)::float8 AS required, COALESCE(p.paid, 0)::float8 AS paid
  FROM students s
  JOIN classes c ON c.id = s.class_id
  LEFT JOIN (SELECT class_id, SUM(amount) AS required FROM fee_structures WHERE term_id = $1 GROUP BY class_id) fs ON fs.class_id = s.class_id
  LEFT JOIN (SELECT student_id, SUM(amount) AS paid FROM fee_payments WHERE term_id = $1 GROUP BY student_id) p ON p.student_id = s.id
  WHERE s.status = 'active' ${extraWhere}`;

const mapStudentRow = (r) => ({
  id: r.id, fullName: r.full_name, admissionNumber: r.admission_number, classId: r.class_id,
  className: r.class_name, gradeLevel: r.grade_level, required: r.required, paid: r.paid,
});

// Everything the finance dashboard shows, in one request (one round trip keeps the portal quick).
const getFinanceDashboard = asyncHandler(async (req, res) => {
  const termId = await resolveTermId(req.query.termId);
  const today = todayAtSchool();
  const weekStart = mondayOf(today);

  const opening = await cashbook.getOpening();
  const [termR, studentsR, cashR, weeklyR, latestR, expR, remR, balance] = await Promise.all([
    query(`SELECT id, name, start_date::text AS start_date, end_date::text AS end_date, fee_schedule FROM terms WHERE id = $1`, [termId]),
    query(studentRowsSql(), [termId]),
    // everything paid into the account: school fees and other income
    query(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE d = $1::date), 0)::float8 AS today,
              COALESCE(SUM(amount) FILTER (WHERE d >= $2::date AND d <= $1::date), 0)::float8 AS week
       FROM (SELECT paid_on AS d, amount FROM fee_payments UNION ALL SELECT received_on, amount FROM other_income) money_in`,
      [today, weekStart]
    ),
    query(
      `SELECT date_trunc('week', paid_on)::date::text AS week_start, SUM(amount)::float8 AS total
       FROM fee_payments WHERE term_id = $1 GROUP BY 1 ORDER BY 1`,
      [termId]
    ),
    query(
      `SELECT fp.id, fp.amount::float8 AS amount, fp.paid_on::text AS paid_on, fp.reference, fp.method,
              s.full_name, s.admission_number, c.name AS class_name
       FROM fee_payments fp
       JOIN students s ON s.id = fp.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       ORDER BY fp.paid_on DESC, fp.created_at DESC LIMIT 10`
    ),
    query(
      `SELECT category, SUM(amount)::float8 AS total FROM expenses WHERE term_id = $1 GROUP BY category ORDER BY total DESC`,
      [termId]
    ),
    query(
      `SELECT DISTINCT ON (student_id) student_id, created_at, (created_at AT TIME ZONE $2)::date::text AS day
       FROM fee_reminders WHERE term_id = $1 ORDER BY student_id, created_at DESC`,
      [termId, TZ]
    ),
    cashbook.balanceNow({ query }, opening, today),
  ]);

  const t = termR.rows[0];
  if (!t) throw new AppError('Term not found.', 404, 'NOT_FOUND');

  res.json(buildDashboard({
    term: { id: t.id, name: t.name, startDate: t.start_date, endDate: t.end_date },
    today,
    students: studentsR.rows.map(mapStudentRow),
    schedule: normalizeSchedule(t.fee_schedule),
    cash: { ...cashR.rows[0], balance },
    openingBalanceSet: opening.set,
    weeklyRows: weeklyR.rows.map((r) => ({ weekStart: r.week_start, total: r.total })),
    latestPayments: latestR.rows.map((r) => ({
      id: r.id, amount: r.amount, paidOn: r.paid_on, reference: r.reference, method: r.method,
      studentName: r.full_name, admissionNumber: r.admission_number, className: r.class_name,
    })),
    expenseRows: expR.rows,
    lastReminders: new Map(remR.rows.map((r) => [r.student_id, { createdAt: r.created_at, day: r.day }])),
  }));
});

// Set (or clear, with an empty list) the dates by which parents are expected to have paid.
const setFeeSchedule = asyncHandler(async (req, res) => {
  const { termId, milestones } = req.body;
  const normalized = normalizeSchedule(milestones);
  if (normalized.length !== milestones.length) {
    throw new AppError('One of the dates is not a valid date.', 422, 'INVALID_SCHEDULE');
  }
  const problem = validateSchedule(normalized);
  if (problem) throw new AppError(problem, 422, 'INVALID_SCHEDULE');

  const { rows } = await query(
    `UPDATE terms SET fee_schedule = $2 WHERE id = $1 RETURNING id, fee_schedule`,
    [termId, normalized.length ? JSON.stringify(normalized) : null]
  );
  if (!rows[0]) throw new AppError('Term not found.', 404, 'NOT_FOUND');
  await logAction(req, { action: 'fee_schedule.set', entityType: 'term', entityId: termId, details: { milestones: normalized } });
  res.json({ schedule: normalized.length ? normalized : null });
});

// "Send reminder": records the reminder (the parent sees it in their portal) and hands back the
// wording plus the parent's number, so staff can also send it by WhatsApp or SMS. This system has
// no SMS gateway, so it never sends a text by itself.
const sendFeeReminder = asyncHandler(async (req, res) => {
  const { studentId } = req.body;
  const termId = await resolveTermId(req.body.termId);
  const today = todayAtSchool();

  const { rows: termRows } = await query('SELECT id, name, fee_schedule FROM terms WHERE id = $1', [termId]);
  if (!termRows[0]) throw new AppError('Term not found.', 404, 'NOT_FOUND');

  const { rows } = await query(studentRowsSql('AND s.id = $2'), [termId, studentId]);
  if (!rows[0]) throw new AppError('Learner not found, or not an active learner.', 404, 'NOT_FOUND');

  const student = mapStudentRow(rows[0]);
  const standing = computeStanding(student, normalizeSchedule(termRows[0].fee_schedule), today);
  if (standing.overdue <= 0) {
    throw new AppError('This learner has no overdue balance, so there is nothing to remind about.', 422, 'NO_OVERDUE');
  }

  const { rows: already } = await query(
    `SELECT 1 FROM fee_reminders
     WHERE student_id = $1 AND term_id = $2 AND (created_at AT TIME ZONE $3)::date = $4::date LIMIT 1`,
    [studentId, termId, TZ, today]
  );
  if (already[0]) throw new AppError('A reminder was already sent for this learner today.', 409, 'ALREADY_REMINDED');

  const school = await getSchoolProfile();
  const message = buildReminderMessage({
    schoolName: school.name, studentName: student.fullName, admissionNumber: student.admissionNumber,
    termName: termRows[0].name, overdue: standing.overdue, balance: standing.balance,
  });

  const { rows: saved } = await query(
    `INSERT INTO fee_reminders (student_id, term_id, amount, message, sent_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at`,
    [studentId, termId, standing.overdue, message, req.user.id]
  );
  const { rows: parents } = await query(
    `SELECT u.full_name, u.phone FROM parent_student ps JOIN users u ON u.id = ps.parent_id
     WHERE ps.student_id = $1 AND u.is_active = true ORDER BY u.full_name`,
    [studentId]
  );

  await logAction(req, { action: 'fee_reminder.send', entityType: 'student', entityId: studentId, details: { termId, overdue: standing.overdue } });
  res.status(201).json({
    reminder: { id: saved[0].id, createdAt: saved[0].created_at },
    message,
    parents: parents.map((p) => ({ name: p.full_name, phone: p.phone, whatsapp: toWhatsAppNumber(p.phone) })),
  });
});

module.exports = { createExpense, listExpenses, getFinanceSummary, getFinanceDashboard, setFeeSchedule, sendFeeReminder };
