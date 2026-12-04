const { query, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { isSchoolWide, assertIsClassTeacher } = require('../middleware/scope');

const TEACHER_ROLES_SQL = `('teacher','senior_teacher','head_teacher','deputy_head_teacher')`;

const listClasses = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT c.id, c.name, c.grade_level, c.academic_year_id, c.class_teacher_id,
            u.full_name AS class_teacher_name,
            CASE WHEN c.class_teacher_id IS NULL THEN 0
                 ELSE (SELECT COUNT(*)::int FROM classes c2 WHERE c2.class_teacher_id = c.class_teacher_id) END AS class_teacher_classes_count,
            (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.status = 'active') AS learner_count
     FROM classes c LEFT JOIN users u ON u.id = c.class_teacher_id
     ORDER BY c.grade_level, c.name`
  );
  res.json({ classes: rows });
});

// The class teacher is a different job from a subject teacher. Each class has ONE class teacher, and a
// teacher can be the class teacher of ONE class only (they can still teach subjects in any number of classes).
async function assertCanBeClassTeacher(db, teacherId, exceptClassId = null) {
  const t = await db.query(
    `SELECT u.full_name FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1 AND u.deleted_at IS NULL AND r.name IN ${TEACHER_ROLES_SQL}`, [teacherId]);
  if (!t.rows[0]) throw new AppError('That user is not registered as a teacher.', 422, 'INVALID_TEACHER');
  const other = await db.query(
    'SELECT name FROM classes WHERE class_teacher_id = $1 AND ($2::int IS NULL OR id <> $2) ORDER BY id LIMIT 1', [teacherId, exceptClassId]);
  if (other.rows[0]) {
    throw new AppError(
      `${t.rows[0].full_name} is already the class teacher of ${other.rows[0].name}. A teacher can be class teacher of one class only, so remove them from ${other.rows[0].name} first, or choose another teacher. They can still teach subjects in this class.`,
      409, 'ALREADY_CLASS_TEACHER');
  }
  return t.rows[0].full_name;
}
// The unique index (migration 018) catches a race the checks above can't; say the same thing it would have.
const asClassTeacherConflict = (err) => (err.code === '23505'
  ? new AppError('That teacher has just been made class teacher of another class. A teacher can be class teacher of one class only.', 409, 'ALREADY_CLASS_TEACHER')
  : err);

const createClass = asyncHandler(async (req, res) => {
  const { name, gradeLevel, academicYearId, classTeacherId } = req.body;
  let row;
  try {
    row = await withTransaction(async (client) => {
      if (classTeacherId) await assertCanBeClassTeacher(client, classTeacherId);
      const { rows } = await client.query(
        `INSERT INTO classes (name, grade_level, academic_year_id, class_teacher_id) VALUES ($1,$2,$3,$4) RETURNING *`,
        [name, gradeLevel, academicYearId, classTeacherId || null]);
      return rows[0];
    });
  } catch (err) { throw asClassTeacherConflict(err); }
  await logAction(req, { action: 'class.create', entityType: 'class', entityId: row.id });
  res.status(201).json({ class: row });
});

// Head teacher / deputy / super admin choose a class's class teacher. Choosing someone replaces the old one.
const setClassTeacher = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { teacherId } = req.body;
  let result;
  try {
    result = await withTransaction(async (client) => {
      const cls = (await client.query('SELECT id, name, class_teacher_id FROM classes WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!cls) throw new AppError('Class not found.', 404, 'NOT_FOUND');
      await assertCanBeClassTeacher(client, teacherId, cls.id);
      let replaced = null;
      if (cls.class_teacher_id && cls.class_teacher_id !== teacherId) {
        replaced = (await client.query('SELECT id, full_name AS name FROM users WHERE id = $1', [cls.class_teacher_id])).rows[0] || null;
      }
      const { rows } = await client.query('UPDATE classes SET class_teacher_id = $1 WHERE id = $2 RETURNING *', [teacherId, id]);
      return { row: rows[0], replaced };
    });
  } catch (err) { throw asClassTeacherConflict(err); }
  await logAction(req, { action: 'class.set_class_teacher', entityType: 'class', entityId: id, details: { teacherId, replacedTeacherId: result.replaced && result.replaced.id } });
  res.json({ class: result.row, replacedTeacher: result.replaced });
});

// Takes the class teacher off a class (for example to move them to a different class).
const clearClassTeacher = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const before = (await query(
    `SELECT c.name, u.id AS teacher_id, u.full_name AS teacher_name FROM classes c LEFT JOIN users u ON u.id = c.class_teacher_id WHERE c.id = $1`, [id])).rows[0];
  if (!before) throw new AppError('Class not found.', 404, 'NOT_FOUND');
  await query('UPDATE classes SET class_teacher_id = NULL WHERE id = $1', [id]);
  await logAction(req, { action: 'class.clear_class_teacher', entityType: 'class', entityId: id, details: { teacherId: before.teacher_id } });
  res.json({ message: before.teacher_id ? `${before.teacher_name} is no longer the class teacher of ${before.name}.` : `${before.name} had no class teacher.` });
});

// The teacher's own classes, and in each one which job they do: class teacher, subject teacher (with the
// subjects), or both. They are different roles.
const myClasses = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT c.id, c.name, c.grade_level,
            (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.status = 'active') AS learner_count,
            (c.class_teacher_id = $1) AS is_class_teacher,
            COALESCE((SELECT json_agg(sub.name ORDER BY sub.name) FROM teacher_subjects ts JOIN subjects sub ON sub.id = ts.subject_id
                      WHERE ts.class_id = c.id AND ts.teacher_id = $1), '[]'::json) AS subjects
     FROM classes c
     WHERE c.class_teacher_id = $1 OR EXISTS (SELECT 1 FROM teacher_subjects ts WHERE ts.class_id = c.id AND ts.teacher_id = $1)
     ORDER BY c.grade_level, c.name`, [req.user.id]);
  res.json({ classes: rows.map((r) => ({ ...r, is_subject_teacher: r.subjects.length > 0 })) });
});

const listSubjects = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM subjects ORDER BY name');
  res.json({ subjects: rows });
});

const createSubject = asyncHandler(async (req, res) => {
  const name = (req.body.name || '').trim();
  const code = (req.body.code || '').trim();
  if (name.length < 2) throw new AppError('Give the subject a name (at least 2 characters).', 422, 'VALIDATION_ERROR');
  const { rows } = await query('INSERT INTO subjects (name, code) VALUES ($1,$2) RETURNING *', [name, code || null]);
  await logAction(req, { action: 'subject.create', entityType: 'subject', entityId: rows[0].id });
  res.status(201).json({ subject: rows[0] });
});

const assignTeacher = asyncHandler(async (req, res) => {
  const { teacherId, classId, subjectId } = req.body;
  const teacherCheck = await query(
    `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 AND u.deleted_at IS NULL AND r.name IN ${TEACHER_ROLES_SQL}`, [teacherId]);
  if (!teacherCheck.rows.length) throw new AppError('That user is not registered as a teacher.', 422, 'INVALID_TEACHER');
  const exists = await query('SELECT (SELECT COUNT(*) FROM classes WHERE id = $1)::int AS c, (SELECT COUNT(*) FROM subjects WHERE id = $2)::int AS s', [classId, subjectId]);
  if (!exists.rows[0].c) throw new AppError('That class does not exist.', 422, 'INVALID_CLASS');
  if (!exists.rows[0].s) throw new AppError('That subject does not exist.', 422, 'INVALID_SUBJECT');
  const { rows } = await query(
    `INSERT INTO teacher_subjects (teacher_id, class_id, subject_id) VALUES ($1,$2,$3)
     ON CONFLICT (teacher_id, class_id, subject_id) DO NOTHING RETURNING *`, [teacherId, classId, subjectId]);
  await logAction(req, { action: 'teacher.assign_subject', entityType: 'class', entityId: classId, details: { teacherId, subjectId } });
  res.status(201).json({ assignment: rows[0] || { teacherId, classId, subjectId, alreadyAssigned: true } });
});

// Removes a teacher from one class+subject. Their timetable slots for that class+subject go with
// it, so the schedule never shows someone who no longer teaches it.
const removeAssignment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  await withTransaction(async (client) => {
    const { rows } = await client.query('DELETE FROM teacher_subjects WHERE id = $1 RETURNING *', [id]);
    if (!rows[0]) throw new AppError('Assignment not found.', 404, 'NOT_FOUND');
    await client.query(
      'DELETE FROM timetable_slots WHERE teacher_id = $1 AND class_id = $2 AND subject_id = $3',
      [rows[0].teacher_id, rows[0].class_id, rows[0].subject_id]);
  });
  await logAction(req, { action: 'teacher.remove_subject_assignment', entityType: 'teacher_subjects', entityId: id });
  res.json({ message: 'Removed.' });
});

// Hands a class+subject to a different teacher; that subject's timetable slots move with it.
const changeAssignment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { teacherId } = req.body;
  const teacherCheck = await query(
    `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 AND u.deleted_at IS NULL AND r.name IN ${TEACHER_ROLES_SQL}`, [teacherId]);
  if (!teacherCheck.rows.length) throw new AppError('That user is not registered as a teacher.', 422, 'INVALID_TEACHER');
  const updated = await withTransaction(async (client) => {
    const { rows: old } = await client.query('SELECT * FROM teacher_subjects WHERE id = $1', [id]);
    if (!old[0]) throw new AppError('Assignment not found.', 404, 'NOT_FOUND');
    const dup = await client.query(
      'SELECT 1 FROM teacher_subjects WHERE teacher_id = $1 AND class_id = $2 AND subject_id = $3 AND id <> $4',
      [teacherId, old[0].class_id, old[0].subject_id, id]);
    if (dup.rows.length) throw new AppError('That teacher already teaches this subject in this class.', 409, 'ALREADY_ASSIGNED');
    const { rows } = await client.query('UPDATE teacher_subjects SET teacher_id = $1 WHERE id = $2 RETURNING *', [teacherId, id]);
    await client.query(
      'UPDATE timetable_slots SET teacher_id = $1 WHERE teacher_id = $2 AND class_id = $3 AND subject_id = $4',
      [teacherId, old[0].teacher_id, old[0].class_id, old[0].subject_id]);
    return rows[0];
  });
  await logAction(req, { action: 'teacher.change_subject_assignment', entityType: 'teacher_subjects', entityId: id, details: { teacherId } });
  res.json({ assignment: updated });
});

const teacherAssignments = asyncHandler(async (req, res) => {
  const { teacherId } = req.params;
  if (['teacher', 'senior_teacher'].includes(req.user.role) && req.user.id !== teacherId) {
    throw new AppError('You can only view your own class assignments.', 403, 'FORBIDDEN');
  }
  if (req.user.role === 'parent' || req.user.role === 'finance_office_staff') throw new AppError('Not permitted.', 403, 'FORBIDDEN');
  const { rows } = await query(
    `SELECT ts.id, c.id AS class_id, c.name AS class_name, sub.id AS subject_id, sub.name AS subject_name
     FROM teacher_subjects ts JOIN classes c ON c.id = ts.class_id JOIN subjects sub ON sub.id = ts.subject_id
     WHERE ts.teacher_id = $1 ORDER BY c.name, sub.name`, [teacherId]);
  res.json({ assignments: rows });
});

const listAllAssignments = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT ts.id, c.id AS class_id, c.name AS class_name, sub.id AS subject_id, sub.name AS subject_name,
            u.id AS teacher_id, u.full_name AS teacher_name
     FROM teacher_subjects ts JOIN classes c ON c.id = ts.class_id
     JOIN subjects sub ON sub.id = ts.subject_id JOIN users u ON u.id = ts.teacher_id
     ORDER BY c.name, sub.name, u.full_name`);
  res.json({ assignments: rows });
});

const listTeachersForAssignment = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.full_name,
            (SELECT c.id FROM classes c WHERE c.class_teacher_id = u.id ORDER BY c.id LIMIT 1) AS class_teacher_of_id,
            (SELECT c.name FROM classes c WHERE c.class_teacher_id = u.id ORDER BY c.id LIMIT 1) AS class_teacher_of_name
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.name IN ${TEACHER_ROLES_SQL} AND u.is_active AND u.deleted_at IS NULL ORDER BY u.full_name`);
  res.json({ teachers: rows });
});

async function loadRoster(req, classId) {
  if (!isSchoolWide(req.user.role) && req.user.role !== 'finance_office_staff') {
    await assertIsClassTeacher(req.user.id, classId);
  }
  const classRow = await query('SELECT name FROM classes WHERE id = $1', [classId]);
  if (!classRow.rows[0]) throw new AppError('Class not found.', 404, 'NOT_FOUND');
  const { rows } = await query(
    `SELECT s.id AS student_id, s.full_name AS student_name, s.admission_number, s.birth_certificate_no, s.date_of_birth,
            u.id AS parent_id, u.full_name AS parent_name, u.email AS parent_email, u.phone AS parent_phone,
            u.id_number AS parent_id_number, ps.relationship
     FROM students s
     LEFT JOIN parent_student ps ON ps.student_id = s.id
     LEFT JOIN users u ON u.id = ps.parent_id
     WHERE s.class_id = $1 AND s.status = 'active' ORDER BY s.full_name`, [classId]);
  return { className: classRow.rows[0].name, rows };
}

// Class teacher's live view of learners + parent/guardian contact details. NEVER includes a
// password: passwords are one-way hashed, so nobody (including the school) can read one back —
// the class teacher gets a "reset password" action instead (see parentController).
const classRoster = asyncHandler(async (req, res) => {
  const { className, rows } = await loadRoster(req, req.params.id);
  res.json({ className, roster: rows });
});

const exportClassRoster = asyncHandler(async (req, res) => {
  const { className, rows } = await loadRoster(req, req.params.id);
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Student Name', 'Admission No', 'Birth Cert Entry No', 'Date of Birth', 'Parent/Guardian Name', 'Parent Email', 'Parent Phone', 'Parent ID Number', 'Relationship'];
  const lines = rows.map(r => [
    r.student_name, r.admission_number, r.birth_certificate_no,
    r.date_of_birth ? new Date(r.date_of_birth).toISOString().slice(0, 10) : '',
    r.parent_name || 'Not yet registered', r.parent_email, r.parent_phone, r.parent_id_number, r.relationship,
  ].map(esc).join(','));
  res.set('Content-Type', 'text/csv');
  res.set('Content-Disposition', `attachment; filename="${className.replace(/\s+/g, '-')}-roster.csv"`);
  res.send([header.join(','), ...lines].join('\n'));
});

module.exports = {
  listClasses, createClass, setClassTeacher, clearClassTeacher, myClasses, listSubjects, createSubject,
  assignTeacher, removeAssignment, changeAssignment, teacherAssignments, listAllAssignments, listTeachersForAssignment,
  classRoster, exportClassRoster,
};
