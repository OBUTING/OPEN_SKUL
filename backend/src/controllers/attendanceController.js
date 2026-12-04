const { query, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { isSchoolWide, isTeachingRole, assertTeacherAssignedToClass, assertCanAccessStudent } = require('../middleware/scope');

// Bulk upsert attendance for a whole class on one date.
const markAttendance = asyncHandler(async (req, res) => {
  const { classId, date, records } = req.body;

  if (isTeachingRole(req.user.role)) {
    await assertTeacherAssignedToClass(req.user.id, classId);
  }

  const saved = await withTransaction(async (client) => {
    const results = [];
    for (const r of records) {
      const { rows } = await client.query(
        `INSERT INTO attendance (student_id, class_id, date, status, remark, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (student_id, date) DO UPDATE SET
           status = EXCLUDED.status, remark = EXCLUDED.remark, updated_at = now()
         RETURNING *`,
        [r.studentId, classId, date, r.status, r.remark || null, req.user.id]
      );
      results.push(rows[0]);
    }
    return results;
  });

  await logAction(req, { action: 'attendance.mark', entityType: 'class', entityId: classId, details: { date, count: records.length } });
  res.json({ attendance: saved });
});

const getClassAttendanceForDate = asyncHandler(async (req, res) => {
  const { classId, date } = req.params;
  if (isTeachingRole(req.user.role) && !isSchoolWide(req.user.role)) {
    await assertTeacherAssignedToClass(req.user.id, classId);
  }
  const { rows } = await query(
    `SELECT a.*, s.full_name AS student_name FROM attendance a
     JOIN students s ON s.id = a.student_id
     WHERE a.class_id = $1 AND a.date = $2 ORDER BY s.full_name`,
    [classId, date]
  );
  res.json({ attendance: rows });
});

// CSV of every active learner in the class for one date; learners with no record show "Not marked".
// Same access rule as the on-screen preview: the class's teachers, or school-wide staff.
const exportClassAttendanceForDate = asyncHandler(async (req, res) => {
  const { classId, date } = req.params;
  if (isTeachingRole(req.user.role) && !isSchoolWide(req.user.role)) {
    await assertTeacherAssignedToClass(req.user.id, classId);
  }
  const cls = await query('SELECT name FROM classes WHERE id = $1', [classId]);
  if (!cls.rows[0]) throw new AppError('Class not found.', 404, 'NOT_FOUND');
  const { rows } = await query(
    `SELECT s.full_name, s.admission_number, a.status, a.remark
     FROM students s LEFT JOIN attendance a ON a.student_id = s.id AND a.date = $2
     WHERE s.class_id = $1 AND s.status = 'active' ORDER BY s.full_name`,
    [classId, date]
  );
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const t = String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = ['Student Name,Admission No,Date,Status,Remark',
    ...rows.map(r => [r.full_name, r.admission_number, date, r.status || 'Not marked', r.remark].map(esc).join(','))];
  res.set('Content-Type', 'text/csv');
  res.set('Content-Disposition', `attachment; filename="${cls.rows[0].name.replace(/\s+/g, '-')}-attendance-${date}.csv"`);
  res.send(lines.join('\n'));
});

// Scoped summary for one student — used by the parent dashboard and by teachers/admin.
const getStudentAttendanceSummary = asyncHandler(async (req, res) => {
  const { id: studentId } = req.params;
  await assertCanAccessStudent(req.user, studentId);

  const { rows } = await query(
    `SELECT status, COUNT(*) AS count FROM attendance WHERE student_id = $1 GROUP BY status`,
    [studentId]
  );
  const counts = { present: 0, absent: 0, late: 0 };
  rows.forEach(r => { counts[r.status] = Number(r.count); });
  const total = counts.present + counts.absent + counts.late;
  const rate = total > 0 ? Math.round(((counts.present + counts.late) / total) * 10000) / 100 : null;

  const { rows: recent } = await query(
    `SELECT date, status, remark FROM attendance WHERE student_id = $1 ORDER BY date DESC LIMIT 15`,
    [studentId]
  );

  res.json({ summary: { ...counts, total, attendanceRate: rate }, recent });
});

module.exports = { markAttendance, getClassAttendanceForDate, exportClassAttendanceForDate, getStudentAttendanceSummary };
