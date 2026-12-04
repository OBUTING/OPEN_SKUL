const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { assertCanAccessStudent } = require('../middleware/scope');
const { TZ } = require('../services/feeStanding');

const listFeeStructures = asyncHandler(async (req, res) => {
  const { classId, termId } = req.query;
  const params = [];
  const conditions = [];
  if (classId) { params.push(classId); conditions.push(`fs.class_id = $${params.length}`); }
  if (termId) { params.push(termId); conditions.push(`fs.term_id = $${params.length}`); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await query(
    `SELECT fs.*, c.name AS class_name, t.name AS term_name
     FROM fee_structures fs JOIN classes c ON c.id = fs.class_id JOIN terms t ON t.id = fs.term_id
     ${where} ORDER BY c.name, fs.category`,
    params
  );
  res.json({ feeStructures: rows });
});

const createFeeStructure = asyncHandler(async (req, res) => {
  const { classId, termId, category, amount } = req.body;
  const { rows } = await query(
    `INSERT INTO fee_structures (class_id, term_id, category, amount)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (class_id, term_id, category) DO UPDATE SET amount = EXCLUDED.amount
     RETURNING *`,
    [classId, termId, category, amount]
  );
  await logAction(req, { action: 'fee_structure.set', entityType: 'fee_structure', entityId: rows[0].id, details: req.body });
  res.status(201).json({ feeStructure: rows[0] });
});

const recordPayment = asyncHandler(async (req, res) => {
  const { studentId, termId, amount, paidOn, reference, method } = req.body;

  const studentCheck = await query('SELECT 1 FROM students WHERE id = $1', [studentId]);
  if (!studentCheck.rows.length) throw new AppError('Student not found.', 404, 'NOT_FOUND');

  const { rows } = await query(
    `INSERT INTO fee_payments (student_id, term_id, amount, paid_on, reference, method, recorded_by)
     VALUES ($1,$2,$3, COALESCE($4::date, (now() AT TIME ZONE $5)::date), $6, COALESCE($7, 'other'), $8) RETURNING *`,
    [studentId, termId, amount, paidOn || null, TZ, reference || null, method || null, req.user.id]
  );

  await logAction(req, { action: 'fee_payment.create', entityType: 'student', entityId: studentId, details: { amount, termId, method: method || 'other' } });
  res.status(201).json({ payment: rows[0] });
});

// Required fees for a student's class in a term, minus payments recorded — the balance.
const getStudentBalance = asyncHandler(async (req, res) => {
  const { id: studentId } = req.params;
  const { termId } = req.query;
  await assertCanAccessStudent(req.user, studentId);

  if (!termId) throw new AppError('termId query parameter is required.', 422, 'MISSING_TERM');

  const { rows: studentRows } = await query('SELECT class_id FROM students WHERE id = $1', [studentId]);
  if (!studentRows[0]) throw new AppError('Student not found.', 404, 'NOT_FOUND');

  const { rows: requiredRows } = await query(
    `SELECT category, amount FROM fee_structures WHERE class_id = $1 AND term_id = $2`,
    [studentRows[0].class_id, termId]
  );
  const totalRequired = requiredRows.reduce((sum, r) => sum + Number(r.amount), 0);

  const { rows: paidRows } = await query(
    `SELECT id, amount, paid_on, reference, method FROM fee_payments
     WHERE student_id = $1 AND term_id = $2 ORDER BY paid_on DESC`,
    [studentId, termId]
  );
  const totalPaid = paidRows.reduce((sum, r) => sum + Number(r.amount), 0);

  const balance = Math.round((totalRequired - totalPaid) * 100) / 100;

  // The school office's latest fee reminder, shown to the parent only while a balance is still owing.
  let reminders = [];
  if (balance > 0) {
    ({ rows: reminders } = await query(
      `SELECT message, amount::float8 AS amount, created_at FROM fee_reminders
       WHERE student_id = $1 AND term_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [studentId, termId]
    ));
  }

  res.json({
    breakdown: requiredRows,
    totalRequired,
    totalPaid,
    balance,
    payments: paidRows,
    reminders,
  });
});

// Class-level collection summary — used by the admin dashboard and reports.
const getClassFeeSummary = asyncHandler(async (req, res) => {
  const { classId } = req.params;
  const { termId } = req.query;
  if (!termId) throw new AppError('termId query parameter is required.', 422, 'MISSING_TERM');

  const { rows: requiredRows } = await query(
    `SELECT COALESCE(SUM(amount),0) AS total FROM fee_structures WHERE class_id = $1 AND term_id = $2`,
    [classId, termId]
  );
  const { rows: studentCountRows } = await query(
    `SELECT COUNT(*) FROM students WHERE class_id = $1 AND status = 'active'`,
    [classId]
  );
  const perStudentRequired = Number(requiredRows[0].total);
  const studentCount = Number(studentCountRows[0].count);
  const totalRequired = perStudentRequired * studentCount;

  const { rows: paidRows } = await query(
    `SELECT COALESCE(SUM(fp.amount),0) AS total FROM fee_payments fp
     JOIN students s ON s.id = fp.student_id
     WHERE s.class_id = $1 AND fp.term_id = $2`,
    [classId, termId]
  );
  const totalPaid = Number(paidRows[0].total);

  res.json({
    studentCount,
    perStudentRequired,
    totalRequired,
    totalPaid,
    totalOutstanding: Math.round((totalRequired - totalPaid) * 100) / 100,
    collectionRate: totalRequired > 0 ? Math.round((totalPaid / totalRequired) * 10000) / 100 : null,
  });
});

module.exports = { listFeeStructures, createFeeStructure, recordPayment, getStudentBalance, getClassFeeSummary };
