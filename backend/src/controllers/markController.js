const { query, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { calcPercentage, calcGrade } = require('../utils/grading');
const { getGradingScale } = require('../services/gradingScale');
const { isSchoolWide, isTeachingRole, assertTeacherAssignedToClassSubject, assertCanAccessStudent } = require('../middleware/scope');

// Bulk create/update marks for an assessment. Only while the assessment is editable
// (draft or rejected) — locked once submitted, per the approval workflow.
const enterMarks = asyncHandler(async (req, res) => {
  const { id: assessmentId } = req.params;
  const { marks } = req.body;

  const { rows: aRows } = await query('SELECT * FROM assessments WHERE id = $1', [assessmentId]);
  const assessment = aRows[0];
  if (!assessment) throw new AppError('Assessment not found.', 404, 'NOT_FOUND');

  if (isTeachingRole(req.user.role)) {
    await assertTeacherAssignedToClassSubject(req.user.id, assessment.class_id, assessment.subject_id);
  }
  if (!['draft', 'rejected'].includes(assessment.status)) {
    throw new AppError(`Marks are locked because this assessment is "${assessment.status}".`, 409, 'INVALID_STATE');
  }

  for (const m of marks) {
    if (m.marksObtained > Number(assessment.max_marks)) {
      throw new AppError(`Marks for a student cannot exceed the maximum (${assessment.max_marks}).`, 422, 'MARKS_EXCEED_MAX');
    }
  }

  const scale = await getGradingScale();

  const saved = await withTransaction(async (client) => {
    const results = [];
    for (const m of marks) {
      const percentage = calcPercentage(m.marksObtained, assessment.max_marks);
      const grade = calcGrade(percentage, scale);
      const { rows } = await client.query(
        `INSERT INTO marks (assessment_id, student_id, marks_obtained, percentage, grade, teacher_comment, entered_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (assessment_id, student_id) DO UPDATE SET
           marks_obtained = EXCLUDED.marks_obtained,
           percentage = EXCLUDED.percentage,
           grade = EXCLUDED.grade,
           teacher_comment = EXCLUDED.teacher_comment,
           updated_at = now()
         RETURNING *`,
        [assessmentId, m.studentId, m.marksObtained, percentage, grade, m.teacherComment || null, req.user.id]
      );
      results.push(rows[0]);
    }
    return results;
  });

  await logAction(req, { action: 'marks.enter', entityType: 'assessment', entityId: assessmentId, details: { count: marks.length } });
  res.json({ marks: saved });
});

// Full markbook for an assessment — teacher (own) / admin only, all statuses visible (not gated
// by approval — this is the working view, not the parent-facing view).
const getMarksForAssessment = asyncHandler(async (req, res) => {
  const { id: assessmentId } = req.params;
  const { rows: aRows } = await query('SELECT * FROM assessments WHERE id = $1', [assessmentId]);
  if (!aRows[0]) throw new AppError('Assessment not found.', 404, 'NOT_FOUND');

  if (isTeachingRole(req.user.role) && !isSchoolWide(req.user.role)) {
    await assertTeacherAssignedToClassSubject(req.user.id, aRows[0].class_id, aRows[0].subject_id);
  }

  const { rows } = await query(
    `SELECT m.*, s.full_name AS student_name, s.admission_number
     FROM marks m JOIN students s ON s.id = m.student_id
     WHERE m.assessment_id = $1 ORDER BY s.full_name`,
    [assessmentId]
  );
  res.json({ marks: rows, classAverage: rows.length ? Math.round((rows.reduce((a, r) => a + Number(r.percentage), 0) / rows.length) * 100) / 100 : null });
});

// Parent/teacher/admin view of one student's results. Parents only ever see marks whose
// assessment.status = 'approved' — this is the enforcement point for "parents see approved
// results only" (README section 5).
const getMarksForStudent = asyncHandler(async (req, res) => {
  const { id: studentId } = req.params;
  await assertCanAccessStudent(req.user, studentId);

  const statusFilter = req.user.role === 'parent' ? `AND a.status = 'approved'` : '';

  const { rows } = await query(
    `SELECT m.marks_obtained, m.percentage, m.grade, m.teacher_comment,
            a.name AS assessment_name, a.max_marks, a.status,
            sub.name AS subject_name, t.name AS term_name
     FROM marks m
     JOIN assessments a ON a.id = m.assessment_id
     JOIN subjects sub ON sub.id = a.subject_id
     JOIN terms t ON t.id = a.term_id
     WHERE m.student_id = $1 ${statusFilter}
     ORDER BY a.created_at DESC`,
    [studentId]
  );
  res.json({ marks: rows });
});

module.exports = { enterMarks, getMarksForAssessment, getMarksForStudent, getGradingScale };
