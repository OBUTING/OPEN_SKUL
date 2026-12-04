const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { hashPassword, generateTempPassword } = require('../utils/password');
const { issueTemporaryPassword } = require('../services/accountSecurity');
const { isSchoolWide, assertIsClassTeacher } = require('../middleware/scope');


const registerParentForStudent = asyncHandler(async (req, res) => {
  const { fullName, email, phone, idNumber, studentId, relationship } = req.body;

  const studentRow = await query('SELECT class_id FROM students WHERE id = $1', [studentId]);
  if (!studentRow.rows[0]) throw new AppError('Student not found.', 404, 'NOT_FOUND');
  // Only the learner's own class teacher (not a subject teacher who merely teaches in the class)
  // may register their parents. Head teacher, deputy and super admin may do it for any class.
  if (!isSchoolWide(req.user.role)) await assertIsClassTeacher(req.user.id, studentRow.rows[0].class_id);

  const existing = await query(`SELECT u.id, u.deleted_at, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = $1`, [email]);
  let parentId;
  let temporaryPassword = null;

  if (existing.rows.length) {
    if (existing.rows[0].deleted_at) throw new AppError('This email belongs to a deleted account. Ask an administrator to restore it, or use a different email.', 409, 'EMAIL_IN_USE');
    if (existing.rows[0].role !== 'parent') throw new AppError('This email already belongs to a non-parent account.', 409, 'EMAIL_IN_USE');
    parentId = existing.rows[0].id;
    await query('UPDATE users SET phone = COALESCE($1, phone), id_number = COALESCE($2, id_number) WHERE id = $3',
      [phone || null, idNumber || null, parentId]);
  } else {
    temporaryPassword = generateTempPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const roleRow = await query(`SELECT id FROM roles WHERE name = 'parent'`);
    const { rows } = await query(
      `INSERT INTO users (role_id, full_name, email, phone, id_number, password_hash, must_change_password)
       VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id`,
      [roleRow.rows[0].id, fullName, email, phone, idNumber || null, passwordHash]);
    parentId = rows[0].id;
  }

  await query(
    `INSERT INTO parent_student (parent_id, student_id, relationship) VALUES ($1,$2,$3)
     ON CONFLICT (parent_id, student_id) DO UPDATE SET relationship = EXCLUDED.relationship`,
    [parentId, studentId, relationship || 'guardian']);

  await logAction(req, { action: 'parent.register', entityType: 'student', entityId: studentId, details: { parentId, newAccount: !!temporaryPassword } });
  res.status(201).json({ parent: { id: parentId, fullName, email, phone, idNumber }, temporaryPassword });
});

const linkParentToStudent = asyncHandler(async (req, res) => {
  const { parentId, studentId, relationship, isPrimary } = req.body;
  const parentCheck = await query(`SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 AND r.name = 'parent' AND u.deleted_at IS NULL`, [parentId]);
  if (!parentCheck.rows.length) throw new AppError('That user is not registered as a parent.', 422, 'INVALID_PARENT');
  const studentCheck = await query('SELECT 1 FROM students WHERE id = $1', [studentId]);
  if (!studentCheck.rows.length) throw new AppError('Student not found.', 404, 'NOT_FOUND');
  const { rows } = await query(
    `INSERT INTO parent_student (parent_id, student_id, relationship, is_primary) VALUES ($1,$2,$3,$4)
     ON CONFLICT (parent_id, student_id) DO UPDATE SET relationship = EXCLUDED.relationship RETURNING *`,
    [parentId, studentId, relationship || 'guardian', isPrimary ?? true]);
  await logAction(req, { action: 'parent.link_student', entityType: 'student', entityId: studentId, details: { parentId } });
  res.status(201).json({ link: rows[0] });
});

const unlinkParentFromStudent = asyncHandler(async (req, res) => {
  const { parentId, studentId } = req.params;
  const { rowCount } = await query('DELETE FROM parent_student WHERE parent_id = $1 AND student_id = $2', [parentId, studentId]);
  if (!rowCount) throw new AppError('Link not found.', 404, 'NOT_FOUND');
  await logAction(req, { action: 'parent.unlink_student', entityType: 'student', entityId: studentId, details: { parentId } });
  res.json({ message: 'Unlinked.' });
});

const listChildrenForParent = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT s.id, s.admission_number, s.full_name, ps.relationship, ps.is_primary
     FROM parent_student ps JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = $1`, [req.params.parentId]);
  res.json({ children: rows });
});

// The legitimate need behind "let the class teacher see the parent's password" is: the parent is
// locked out and the teacher must get them back in. A real password can never be shown (it is
// stored as a one-way hash, even the school cannot recover it) — so this issues a fresh one-time
// temporary password instead. A class teacher can only do this for parents of their OWN class.
// Emails the parent a new temporary password (the teacher never sees it). If email isn't set up yet, it is
// handed back once so the teacher can pass it on in person.
const resetParentPassword = asyncHandler(async (req, res) => {
  const { parentId } = req.params;
  const parentCheck = await query(
    `SELECT u.id, u.email, u.full_name FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1 AND r.name = 'parent' AND u.deleted_at IS NULL`, [parentId]);
  if (!parentCheck.rows.length) throw new AppError('Parent not found.', 404, 'NOT_FOUND');

  if (!isSchoolWide(req.user.role)) {
    const owns = await query(
      `SELECT 1 FROM parent_student ps JOIN students s ON s.id = ps.student_id JOIN classes c ON c.id = s.class_id
       WHERE ps.parent_id = $1 AND c.class_teacher_id = $2`, [parentId, req.user.id]);
    if (!owns.rows.length) throw new AppError('You can only reset passwords for parents linked to your own class.', 403, 'FORBIDDEN');
  }

  const result = await issueTemporaryPassword(parentCheck.rows[0]);
  await logAction(req, { action: 'parent.reset_password', entityType: 'user', entityId: parentId, details: { emailed: result.emailed } });
  if (result.emailed) {
    return res.json({ emailed: true, sentTo: result.sentTo, message: `A temporary password has been emailed to ${result.sentTo}.` });
  }
  res.json({
    emailed: false,
    temporaryPassword: result.temporaryPassword,
    message: 'Email is not set up on this system yet, so it could not be emailed. Give this temporary password to the parent yourself. It will not be shown again.',
  });
});

module.exports = { registerParentForStudent, linkParentToStudent, unlinkParentFromStudent, listChildrenForParent, resetParentPassword };
