// These are the checks that make README section 7's RBAC diagram real:
//   Parent -> Own Children Only        Teacher -> Assigned Classes/Subjects Only
// Admin/head-teacher/deputy roles bypass these checks by design (school-wide management).
const { query } = require('../config/db');
const AppError = require('../utils/AppError');

const SCHOOL_WIDE_ROLES = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
// Head/deputy head teacher can ALSO carry a teaching load, on top of their school-wide admin
// powers — additive, not a replacement. Where an existing UNRESTRICTED admin action must stay
// unrestricted, the function checks isSchoolWide FIRST. Where an action is inherently a teaching
// one (creating an assessment, entering marks) the scope check is deliberately unconditional.
const TEACHING_ROLES = ['teacher', 'senior_teacher', 'head_teacher', 'deputy_head_teacher'];

function isSchoolWide(role) { return SCHOOL_WIDE_ROLES.includes(role); }
function isTeachingRole(role) { return TEACHING_ROLES.includes(role); }

async function assertParentOwnsStudent(parentId, studentId) {
  const { rows } = await query('SELECT 1 FROM parent_student WHERE parent_id = $1 AND student_id = $2', [parentId, studentId]);
  if (rows.length === 0) throw new AppError('You can only view records for your own linked children.', 403, 'FORBIDDEN');
}

async function assertTeacherAssignedToClassSubject(teacherId, classId, subjectId) {
  const { rows } = await query(
    'SELECT 1 FROM teacher_subjects WHERE teacher_id = $1 AND class_id = $2 AND subject_id = $3',
    [teacherId, classId, subjectId]
  );
  if (rows.length === 0) throw new AppError('You are not assigned to teach this subject for this class.', 403, 'FORBIDDEN');
}

// Per-class (not per-subject) work such as attendance: the class teacher OR any teacher with at
// least one subject assignment in that class.
async function assertTeacherAssignedToClass(teacherId, classId) {
  const { rows } = await query(
    `SELECT 1 FROM classes WHERE id = $1 AND class_teacher_id = $2
     UNION
     SELECT 1 FROM teacher_subjects WHERE class_id = $1 AND teacher_id = $2`,
    [classId, teacherId]
  );
  if (rows.length === 0) throw new AppError('You are not assigned to this class.', 403, 'FORBIDDEN');
}

// Stricter: only the class's own homeroom teacher (registering learners, roster downloads).
async function assertIsClassTeacher(teacherId, classId) {
  const { rows } = await query('SELECT 1 FROM classes WHERE id = $1 AND class_teacher_id = $2', [classId, teacherId]);
  if (rows.length === 0) throw new AppError("Only this class's class teacher can do this for the class.", 403, 'FORBIDDEN');
}

async function assertCanAccessStudent(user, studentId) {
  if (isSchoolWide(user.role)) return;
  if (user.role === 'parent') return assertParentOwnsStudent(user.id, studentId);
  if (isTeachingRole(user.role)) {
    const { rows } = await query('SELECT class_id FROM students WHERE id = $1', [studentId]);
    if (!rows[0]) throw new AppError('Student not found.', 404, 'NOT_FOUND');
    return assertTeacherAssignedToClass(user.id, rows[0].class_id);
  }
  throw new AppError('You do not have permission to view this record.', 403, 'FORBIDDEN');
}

module.exports = {
  isSchoolWide, isTeachingRole, assertParentOwnsStudent, assertTeacherAssignedToClassSubject,
  assertTeacherAssignedToClass, assertIsClassTeacher, assertCanAccessStudent,
};
