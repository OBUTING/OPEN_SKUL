// Deleting a user keeps their records. See database/migrations/017_user_archive.sql for the idea:
//   archiveUser    closes the account, saves a snapshot of who they were and what they were linked to
//   restoreUser    brings them back exactly as they were (links re-created where still possible)
//   purgeUser      deletes them for good: personal details erased, school records they entered remain
const crypto = require('crypto');
const { query, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { hashPassword } = require('../utils/password');

const ADMIN_ROLES = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

// Counts of what this person has entered, kept in the snapshot so the archive can say what is stored.
const COUNTS_SQL = `
  SELECT (SELECT COUNT(*) FROM marks         WHERE entered_by   = $1)::int AS marks_entered,
         (SELECT COUNT(*) FROM assessments   WHERE created_by   = $1)::int AS assessments_created,
         (SELECT COUNT(*) FROM attendance    WHERE recorded_by  = $1)::int AS attendance_recorded,
         (SELECT COUNT(*) FROM fee_payments  WHERE recorded_by  = $1)::int AS payments_recorded,
         (SELECT COUNT(*) FROM expenses      WHERE recorded_by  = $1)::int AS expenses_recorded,
         (SELECT COUNT(*) FROM announcements WHERE published_by = $1)::int AS announcements_published,
         (SELECT COUNT(*) FROM fee_reminders WHERE sent_by      = $1)::int AS reminders_sent,
         (SELECT COUNT(*) FROM audit_logs    WHERE actor_id     = $1)::int AS audit_entries`;

async function buildSnapshot(db, userId) {
  const profile = (await db.query(
    `SELECT u.id, u.full_name, u.email, u.phone, u.id_number, u.is_active, u.created_at, u.last_login_at, r.name AS role
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [userId])).rows[0];
  const [classTeacherOf, teacherSubjects, timetable, children, counts] = await Promise.all([
    db.query('SELECT id, name FROM classes WHERE class_teacher_id = $1 ORDER BY name', [userId]),
    db.query(`SELECT ts.class_id, ts.subject_id, c.name AS class_name, s.name AS subject_name
              FROM teacher_subjects ts JOIN classes c ON c.id = ts.class_id JOIN subjects s ON s.id = ts.subject_id
              WHERE ts.teacher_id = $1 ORDER BY c.name, s.name`, [userId]),
    db.query(`SELECT class_id, subject_id, day_of_week, start_time::text AS start_time, end_time::text AS end_time
              FROM timetable_slots WHERE teacher_id = $1 ORDER BY day_of_week, start_time`, [userId]),
    db.query(`SELECT ps.student_id, ps.relationship, ps.is_primary, s.full_name, s.admission_number
              FROM parent_student ps JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = $1 ORDER BY s.full_name`, [userId]),
    db.query(COUNTS_SQL, [userId]),
  ]);
  return {
    takenAt: new Date().toISOString(),
    profile,
    links: { classTeacherOf: classTeacherOf.rows, teacherSubjects: teacherSubjects.rows, timetable: timetable.rows, children: children.rows },
    counts: counts.rows[0],
  };
}

// ---- delete (archive) ---------------------------------------------------------------------------
async function archiveUser({ userId, actorId }) {
  return withTransaction(async (c) => {
    const found = (await c.query(
      `SELECT u.id, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1 AND u.deleted_at IS NULL FOR UPDATE OF u`, [userId])).rows[0];
    if (!found) throw new AppError('User not found.', 404, 'NOT_FOUND');
    if (userId === actorId) throw new AppError('You cannot delete your own account.', 400, 'CANNOT_DELETE_SELF');

    if (ADMIN_ROLES.includes(found.role)) {
      const others = (await c.query(
        `SELECT COUNT(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id
         WHERE r.name = ANY($1) AND u.is_active AND u.deleted_at IS NULL AND u.id <> $2`, [ADMIN_ROLES, userId])).rows[0].n;
      if (!others) throw new AppError('This is the last active administrator. Make another administrator first, so the school is never left without one.', 409, 'LAST_ADMIN');
    }

    const snapshot = await buildSnapshot(c, userId);
    await c.query('INSERT INTO user_archive (user_id, snapshot) VALUES ($1, $2)', [userId, JSON.stringify(snapshot)]);

    // Take them out of the live school: no class, subject, timetable or child links while archived.
    await c.query('UPDATE classes SET class_teacher_id = NULL WHERE class_teacher_id = $1', [userId]);
    await c.query('DELETE FROM teacher_subjects WHERE teacher_id = $1', [userId]);
    await c.query('DELETE FROM timetable_slots WHERE teacher_id = $1', [userId]);
    await c.query('DELETE FROM parent_student WHERE parent_id = $1', [userId]);
    await c.query(
      `UPDATE users SET is_active = false, deleted_at = now(), deleted_by = $2, updated_at = now() WHERE id = $1`, [userId, actorId]);
    return snapshot;
  });
}

// ---- the archive ------------------------------------------------------------------------------
const summarise = (s) => ({
  classTeacherOf: s.links.classTeacherOf.map((c) => c.name),
  subjectAssignments: s.links.teacherSubjects.length,
  timetableSlots: s.links.timetable.length,
  children: s.links.children.map((c) => c.full_name),
  counts: s.counts,
});

async function listArchive() {
  const { rows } = await query(
    `SELECT u.id, u.full_name, u.email, u.phone, u.deleted_at, r.name AS role, d.full_name AS deleted_by_name, a.snapshot
     FROM users u JOIN roles r ON r.id = u.role_id JOIN user_archive a ON a.user_id = u.id
     LEFT JOIN users d ON d.id = u.deleted_by
     WHERE u.deleted_at IS NOT NULL AND u.purged_at IS NULL ORDER BY u.deleted_at DESC`);
  return rows.map((r) => ({
    id: r.id, fullName: r.full_name, email: r.email, phone: r.phone, role: r.role,
    deletedAt: r.deleted_at, deletedByName: r.deleted_by_name, summary: summarise(r.snapshot),
  }));
}

async function exportArchived(userId) {
  const row = (await query(
    `SELECT u.deleted_at, a.snapshot FROM users u JOIN user_archive a ON a.user_id = u.id
     WHERE u.id = $1 AND u.deleted_at IS NOT NULL AND u.purged_at IS NULL`, [userId])).rows[0];
  if (!row) throw new AppError('That deleted user was not found.', 404, 'NOT_FOUND');
  const trail = (await query(
    `SELECT action, entity_type, entity_id, created_at FROM audit_logs WHERE actor_id = $1 ORDER BY created_at DESC LIMIT 500`, [userId])).rows;
  return { deletedAt: row.deleted_at, ...row.snapshot, activityTrail: trail };
}

// ---- restore -----------------------------------------------------------------------------------
async function restoreUser({ userId }) {
  return withTransaction(async (c) => {
    const row = (await c.query(
      `SELECT a.snapshot FROM users u JOIN user_archive a ON a.user_id = u.id
       WHERE u.id = $1 AND u.deleted_at IS NOT NULL AND u.purged_at IS NULL FOR UPDATE OF u`, [userId])).rows[0];
    if (!row) throw new AppError('That deleted user was not found.', 404, 'NOT_FOUND');
    const { profile, links } = row.snapshot;

    const classIds = links.classTeacherOf.map((x) => x.id);
    // A teacher is class teacher of one class only, and a class has one class teacher: give back the first class that
    // is still without one (a person archived before that rule existed may have had more).
    const reclaimed = classIds.length
      ? (await c.query(
          `UPDATE classes SET class_teacher_id = $1
           WHERE id = (SELECT id FROM classes WHERE id = ANY($2::int[]) AND class_teacher_id IS NULL ORDER BY id LIMIT 1)
             AND NOT EXISTS (SELECT 1 FROM classes WHERE class_teacher_id = $1)`, [userId, classIds])).rowCount : 0;

    await c.query(
      `INSERT INTO teacher_subjects (teacher_id, class_id, subject_id)
       SELECT $1, x.class_id, x.subject_id FROM jsonb_to_recordset($2::jsonb) AS x(class_id int, subject_id int)
       WHERE EXISTS (SELECT 1 FROM classes WHERE id = x.class_id) AND EXISTS (SELECT 1 FROM subjects WHERE id = x.subject_id)
       ON CONFLICT DO NOTHING`, [userId, JSON.stringify(links.teacherSubjects)]);
    await c.query(
      `INSERT INTO timetable_slots (teacher_id, class_id, subject_id, day_of_week, start_time, end_time)
       SELECT $1, x.class_id, x.subject_id, x.day_of_week, x.start_time::time, x.end_time::time
       FROM jsonb_to_recordset($2::jsonb) AS x(class_id int, subject_id int, day_of_week int, start_time text, end_time text)
       WHERE EXISTS (SELECT 1 FROM classes WHERE id = x.class_id) AND EXISTS (SELECT 1 FROM subjects WHERE id = x.subject_id)`,
      [userId, JSON.stringify(links.timetable)]);
    await c.query(
      `INSERT INTO parent_student (parent_id, student_id, relationship, is_primary)
       SELECT $1, x.student_id, x.relationship, x.is_primary
       FROM jsonb_to_recordset($2::jsonb) AS x(student_id uuid, relationship text, is_primary boolean)
       WHERE EXISTS (SELECT 1 FROM students WHERE id = x.student_id)
       ON CONFLICT DO NOTHING`, [userId, JSON.stringify(links.children)]);

    await c.query(
      `UPDATE users SET deleted_at = NULL, deleted_by = NULL, is_active = $2, updated_at = now() WHERE id = $1`,
      [userId, profile.is_active !== false]);
    await c.query('DELETE FROM user_archive WHERE user_id = $1', [userId]);
    return { profile, classesNotRestored: classIds.length - reclaimed };
  });
}

// ---- delete permanently --------------------------------------------------------------------------
async function purgeUser({ userId }) {
  return withTransaction(async (c) => {
    const row = (await c.query(
      `SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NOT NULL AND purged_at IS NULL FOR UPDATE`, [userId])).rows[0];
    if (!row) throw new AppError('That deleted user was not found.', 404, 'NOT_FOUND');

    await c.query('DELETE FROM user_archive WHERE user_id = $1', [userId]);
    // Remove the row altogether when nothing else refers to it. Almost always something does (the audit log
    // records every login), so the fallback keeps the row but erases every personal detail on it.
    await c.query('SAVEPOINT purge');
    try {
      await c.query('DELETE FROM users WHERE id = $1', [userId]);
      return { method: 'erased' };
    } catch (err) {
      if (err.code !== '23503') throw err;
      await c.query('ROLLBACK TO SAVEPOINT purge');
    }
    const scrambled = await hashPassword(crypto.randomBytes(24).toString('hex'), 4);
    await c.query(
      `UPDATE users SET full_name = 'Deleted user', email = $2, phone = NULL, id_number = NULL, password_hash = $3,
              is_active = false, must_change_password = false, purged_at = now(), updated_at = now() WHERE id = $1`,
      [userId, `deleted-${userId.replace(/-/g, '')}@deleted.invalid`, scrambled]);
    return { method: 'anonymised' };
  });
}

module.exports = { ADMIN_ROLES, archiveUser, listArchive, exportArchived, restoreUser, purgeUser };
