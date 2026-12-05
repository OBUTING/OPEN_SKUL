const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');

const listAcademicYears = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM academic_years ORDER BY start_date DESC');
  res.json({ academicYears: rows });
});

const createAcademicYear = asyncHandler(async (req, res) => {
  const { name, startDate, endDate } = req.body;
  const { rows } = await query(
    'INSERT INTO academic_years (name, start_date, end_date) VALUES ($1,$2,$3) RETURNING *',
    [name, startDate, endDate]
  );
  await logAction(req, { action: 'academic_year.create', entityType: 'academic_year', entityId: rows[0].id });
  res.status(201).json({ academicYear: rows[0] });
});

const listTerms = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT t.*, ay.name AS academic_year_name FROM terms t
     JOIN academic_years ay ON ay.id = t.academic_year_id
     ORDER BY t.start_date DESC`
  );
  res.json({ terms: rows });
});

const createTerm = asyncHandler(async (req, res) => {
  const { academicYearId, name, startDate, endDate, isCurrent } = req.body;
  if (isCurrent) await query('UPDATE terms SET is_current = false WHERE is_current = true');
  const { rows } = await query(
    'INSERT INTO terms (academic_year_id, name, start_date, end_date, is_current) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [academicYearId, name, startDate, endDate, !!isCurrent]
  );
  await logAction(req, { action: 'term.create', entityType: 'term', entityId: rows[0].id });
  res.status(201).json({ term: rows[0] });
});

const getCurrentTerm = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM terms WHERE is_current = true LIMIT 1');
  if (!rows[0]) throw new AppError('No current term has been configured yet.', 404, 'NOT_FOUND');
  res.json({ term: rows[0] });
});

module.exports = { listAcademicYears, createAcademicYear, listTerms, createTerm, getCurrentTerm };
