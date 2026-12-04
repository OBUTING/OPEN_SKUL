const { query, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { isSchoolWide, isTeachingRole, assertCanAccessStudent, assertIsClassTeacher } = require('../middleware/scope');

const STUDENT_FIELDS = `s.id, s.admission_number, s.full_name, s.date_of_birth, s.birth_certificate_no, s.gender,
  s.house_team, s.status, s.class_id, c.name AS class_name, c.grade_level`;

const UNASSIGNED_PARENT_SQL = `NOT EXISTS (SELECT 1 FROM parent_student ps WHERE ps.student_id = s.id)`;

// Admin/finance: all students (optionally by class). Teacher: only students in their classes.
// unassignedParent=true keeps only students with no parent registered yet — that's what the
// "Register a Parent/Guardian" picker uses so already-registered children drop off the list.
const listStudents = asyncHandler(async (req, res) => {
  const { classId, unassignedParent } = req.query;
  const wantUnassigned = unassignedParent === 'true';
  const role = req.user.role;

  if (isSchoolWide(role) || role === 'finance_office_staff') {
    const params = [];
    const conditions = [];
    if (classId) { params.push(classId); conditions.push(`s.class_id = $${params.length}`); }
    if (wantUnassigned) conditions.push(UNASSIGNED_PARENT_SQL);
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await query(
      `SELECT ${STUDENT_FIELDS} FROM students s LEFT JOIN classes c ON c.id = s.class_id ${where} ORDER BY c.name, s.full_name`,
      params
    );
    return res.json({ students: rows });
  }

  if (isTeachingRole(role)) {
    const params = [req.user.id];
    const conditions = [];
    if (classId) { params.push(classId); conditions.push(`s.class_id = $${params.length}`); }
    if (wantUnassigned) conditions.push(UNASSIGNED_PARENT_SQL);
    const extra = conditions.length ? `AND ${conditions.join(' AND ')}` : '';
    const { rows } = await query(
      `SELECT DISTINCT ${STUDENT_FIELDS} FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       WHERE s.class_id IN (
         SELECT class_id FROM teacher_subjects WHERE teacher_id = $1
         UNION SELECT id FROM classes WHERE class_teacher_id = $1
       ) ${extra}
       ORDER BY s.full_name`,
      params
    );
    return res.json({ students: rows });
  }

  throw new AppError('Use /api/students/my-children to view your linked children.', 403, 'FORBIDDEN');
});

const myChildren = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT ${STUDENT_FIELDS}, ps.relationship FROM students s
     LEFT JOIN classes c ON c.id = s.class_id
     JOIN parent_student ps ON ps.student_id = s.id
     WHERE ps.parent_id = $1 ORDER BY s.full_name`,
    [req.user.id]
  );
  res.json({ students: rows });
});

const getStudent = asyncHandler(async (req, res) => {
  await assertCanAccessStudent(req.user, req.params.id);
  const { rows } = await query(
    `SELECT ${STUDENT_FIELDS} FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE s.id = $1`,
    [req.params.id]
  );
  if (!rows[0]) throw new AppError('Student not found.', 404, 'NOT_FOUND');
  res.json({ student: rows[0] });
});

const createStudent = asyncHandler(async (req, res) => {
  const { admissionNumber, fullName, dateOfBirth, birthCertificateNo, gender, classId, houseTeam, admissionEnquiryId } = req.body;

  // A class's own class teacher may register learners into it (a subject/assisting teacher may
  // not). Head teacher, deputy and super admin may admit and register into ANY class, and are the
  // only ones who can admit an applicant from the admissions inbox.
  const schoolWide = isSchoolWide(req.user.role);
  if (admissionEnquiryId && !schoolWide) {
    throw new AppError('Only the head teacher, deputy head teacher or an administrator can admit an applicant.', 403, 'FORBIDDEN');
  }
  if (!classId) throw new AppError('Choose a class for this learner.', 422, 'CLASS_REQUIRED');
  if (!schoolWide) await assertIsClassTeacher(req.user.id, classId);
  const classRow = await query('SELECT 1 FROM classes WHERE id = $1', [classId]);
  if (!classRow.rows.length) throw new AppError('That class does not exist.', 422, 'INVALID_CLASS');

  const existingAdm = await query('SELECT 1 FROM students WHERE admission_number = $1', [admissionNumber]);
  if (existingAdm.rows.length) throw new AppError('A student with this admission number already exists.', 409, 'DUPLICATE_ADMISSION_NUMBER');

  const existingCert = await query('SELECT 1 FROM students WHERE birth_certificate_no = $1', [birthCertificateNo]);
  if (existingCert.rows.length) throw new AppError('This child is already registered — that birth certificate entry number belongs to an existing student.', 409, 'DUPLICATE_BIRTH_CERT');

  if (admissionEnquiryId) {
    const enq = await query('SELECT status FROM admission_enquiries WHERE id = $1', [admissionEnquiryId]);
    if (!enq.rows.length) throw new AppError('That admission application was not found.', 404, 'NOT_FOUND');
    if (enq.rows[0].status === 'admitted') throw new AppError('This applicant has already been admitted.', 409, 'ALREADY_ADMITTED');
  }

  // Registering the learner and marking the application admitted happen together, so a failure
  // can't leave a learner registered with the application still showing as open (or the reverse).
  const student = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO students (admission_number, full_name, date_of_birth, birth_certificate_no, gender, class_id, house_team)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [admissionNumber, fullName, dateOfBirth || null, birthCertificateNo, gender || null, classId, houseTeam || null]
    );
    if (admissionEnquiryId) {
      const upd = await client.query(
        `UPDATE admission_enquiries SET status = 'admitted', student_id = $1, admitted_at = now(), admitted_by = $2
         WHERE id = $3 AND status <> 'admitted'`, [rows[0].id, req.user.id, admissionEnquiryId]);
      if (!upd.rowCount) throw new AppError('This applicant has already been admitted.', 409, 'ALREADY_ADMITTED');
    }
    return rows[0];
  });
  await logAction(req, { action: admissionEnquiryId ? 'student.admit' : 'student.create', entityType: 'student', entityId: student.id,
    details: admissionEnquiryId ? { admissionEnquiryId, classId } : { classId } });
  res.status(201).json({ student });
});

const updateStudent = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { fullName, classId, houseTeam, status, dateOfBirth, birthCertificateNo } = req.body;
  if (status && !['active', 'transferred', 'archived'].includes(status)) {
    throw new AppError('Invalid status.', 422, 'INVALID_STATUS');
  }
  // The entry number is mandatory and unique, so it can be corrected but never blanked or duplicated.
  let entryNo = birthCertificateNo ?? null;
  if (entryNo !== null) {
    if (typeof entryNo !== 'string' || !entryNo.trim() || entryNo.trim().length > 30) {
      throw new AppError('The birth certificate entry number must be 1–30 characters.', 422, 'INVALID_BIRTH_CERT');
    }
    entryNo = entryNo.trim();
  }
  let rows;
  try {
    ({ rows } = await query(
      `UPDATE students SET
         full_name = COALESCE($1, full_name), class_id = COALESCE($2, class_id),
         house_team = COALESCE($3, house_team), status = COALESCE($4, status),
         date_of_birth = COALESCE($5, date_of_birth), birth_certificate_no = COALESCE($6, birth_certificate_no),
         updated_at = now()
       WHERE id = $7 RETURNING *`,
      [fullName ?? null, classId ?? null, houseTeam ?? null, status ?? null, dateOfBirth ?? null, entryNo, id]
    ));
  } catch (err) {
    if (err.code === '23505' && /birth_certificate_no/.test(err.constraint || '')) {
      throw new AppError('Another learner is already registered with that birth certificate entry number.', 409, 'DUPLICATE_BIRTH_CERT');
    }
    throw err;
  }
  if (!rows[0]) throw new AppError('Student not found.', 404, 'NOT_FOUND');
  await logAction(req, { action: 'student.update', entityType: 'student', entityId: id, details: req.body });
  res.json({ student: rows[0] });
});

module.exports = { listStudents, myChildren, getStudent, createStudent, updateStudent };
