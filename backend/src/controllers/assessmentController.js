const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { isSchoolWide, isTeachingRole, assertTeacherAssignedToClassSubject } = require('../middleware/scope');

const ASSESSMENT_FIELDS = `a.id, a.name, a.max_marks, a.status, a.submitted_at, a.reviewed_at,
  a.review_comment, a.class_id, c.name AS class_name, a.subject_id, sub.name AS subject_name,
  a.term_id, a.created_by, creator.full_name AS created_by_name`;

const ASSESSMENT_JOINS = `
  FROM assessments a
  JOIN classes c ON c.id = a.class_id
  JOIN subjects sub ON sub.id = a.subject_id
  JOIN users creator ON creator.id = a.created_by`;

const listAssessments = asyncHandler(async (req, res) => {
  const { classId, status } = req.query;
  const params = [];
  const conditions = [];

  if (!isSchoolWide(req.user.role)) {
    if (!isTeachingRole(req.user.role)) throw new AppError('Not permitted.', 403, 'FORBIDDEN');
    params.push(req.user.id);
    conditions.push(`a.class_id IN (SELECT class_id FROM teacher_subjects WHERE teacher_id = $${params.length})`);
  }
  if (classId) { params.push(classId); conditions.push(`a.class_id = $${params.length}`); }
  if (status) { params.push(status); conditions.push(`a.status = $${params.length}`); }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT ${ASSESSMENT_FIELDS} ${ASSESSMENT_JOINS} ${where} ORDER BY a.created_at DESC`,
    params
  );
  res.json({ assessments: rows });
});

const createAssessment = asyncHandler(async (req, res) => {
  const { classId, subjectId, termId, name, maxMarks } = req.body;

  if (isTeachingRole(req.user.role)) {
    await assertTeacherAssignedToClassSubject(req.user.id, classId, subjectId);
  }

  const { rows } = await query(
    `INSERT INTO assessments (class_id, subject_id, term_id, name, max_marks, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [classId, subjectId, termId, name, maxMarks || 100, req.user.id]
  );

  await logAction(req, { action: 'assessment.create', entityType: 'assessment', entityId: rows[0].id });
  res.status(201).json({ assessment: rows[0] });
});

async function loadAssessmentOr404(id) {
  const { rows } = await query(`SELECT ${ASSESSMENT_FIELDS} ${ASSESSMENT_JOINS} WHERE a.id = $1`, [id]);
  if (!rows[0]) throw new AppError('Assessment not found.', 404, 'NOT_FOUND');
  return rows[0];
}

const getAssessment = asyncHandler(async (req, res) => {
  const assessment = await loadAssessmentOr404(req.params.id);
  if (isTeachingRole(req.user.role) && !isSchoolWide(req.user.role)) {
    await assertTeacherAssignedToClassSubject(req.user.id, assessment.class_id, assessment.subject_id);
  }
  res.json({ assessment });
});

const submitAssessment = asyncHandler(async (req, res) => {
  const assessment = await loadAssessmentOr404(req.params.id);
  if (isTeachingRole(req.user.role)) {
    await assertTeacherAssignedToClassSubject(req.user.id, assessment.class_id, assessment.subject_id);
  }
  if (!['draft', 'rejected'].includes(assessment.status)) {
    throw new AppError(`Cannot submit an assessment that is already "${assessment.status}".`, 409, 'INVALID_STATE');
  }

  const markCount = await query('SELECT COUNT(*) FROM marks WHERE assessment_id = $1', [req.params.id]);
  if (Number(markCount.rows[0].count) === 0) {
    throw new AppError('Enter at least one mark before submitting.', 422, 'NO_MARKS');
  }

  const { rows } = await query(
    `UPDATE assessments SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
    [req.params.id]
  );
  await logAction(req, { action: 'assessment.submit', entityType: 'assessment', entityId: req.params.id });
  res.json({ assessment: rows[0] });
});

const reviewAssessment = (decision) => asyncHandler(async (req, res) => {
  const assessment = await loadAssessmentOr404(req.params.id);
  if (assessment.status !== 'submitted') {
    throw new AppError(`Only submitted assessments can be ${decision}d. This one is "${assessment.status}".`, 409, 'INVALID_STATE');
  }

  const newStatus = decision === 'approve' ? 'approved' : 'rejected';
  const { rows } = await query(
    `UPDATE assessments SET status = $1, reviewed_by = $2, reviewed_at = now(),
       review_comment = $3, updated_at = now() WHERE id = $4 RETURNING *`,
    [newStatus, req.user.id, req.body.comment || null, req.params.id]
  );

  await logAction(req, {
    action: `assessment.${decision}`,
    entityType: 'assessment',
    entityId: req.params.id,
    details: { comment: req.body.comment },
  });
  res.json({ assessment: rows[0] });
});

module.exports = {
  listAssessments,
  createAssessment,
  getAssessment,
  submitAssessment,
  approveAssessment: reviewAssessment('approve'),
  rejectAssessment: reviewAssessment('reject'),
};
