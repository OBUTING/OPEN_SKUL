// Temporary passwords by email, and deleting users (archive, restore, permanent delete).
// Never sends real email: a fake mail transport is plugged in, and any SMTP settings in .env are ignored.
// Everything it creates is removed afterwards.
require('dotenv').config();
const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/config/db');
const mailer = require('../src/services/mailer');
const archive = require('../src/services/userArchive');
const { generateTempPassword, isStrongPassword } = require('../src/utils/password');

const PASSWORD = 'Demo@2026';
const login = async (email, password = PASSWORD) => {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password });
  return { agent, res };
};
const loginAgent = async (email, password) => (await login(email, password)).agent;

const STAMP = Date.now();
const created = [];          // user ids to clean up
let admin, sent, savedSmtpHost;

const makeUser = async (role, label, password = 'Passw0rdA') => {
  const email = `test.${label}.${STAMP}@example.test`;
  const res = await admin.post('/api/users').send({ fullName: `Test ${label}`, email, role, password });
  expect(res.status).toBe(201);
  created.push(res.body.user.id);
  return { id: res.body.user.id, email, password };
};
const fakeMail = () => { sent = []; mailer.setTransportForTests({ sendMail: async (m) => { sent.push(m); } }); };
const noMail = () => { mailer.setTransportForTests(null); };

beforeAll(async () => {
  savedSmtpHost = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;  // tests must never try a real mail server
  noMail();
  await cleanUp();
  admin = await loginAgent('grace.wanjiru@githuraiprimary.ac.ke');
});
// Removes every trace of the users and classes these tests create (also any left behind by an earlier run
// that was interrupted). The test class goes first, because it points at the test teacher.
async function cleanUp() {
  await pool.query(`DELETE FROM classes WHERE name LIKE 'Test Class %'`);
  const ids = (await pool.query(`SELECT id FROM users WHERE email LIKE 'test.%@example.test' OR email LIKE 'deleted-%@deleted.invalid'`)).rows.map((r) => r.id);
  const all = [...new Set([...ids, ...created])];
  await pool.query('DELETE FROM parent_student WHERE parent_id = ANY($1::uuid[])', [all]);
  await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR entity_id = ANY($2::text[])', [all, all]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [all]);
}
afterAll(async () => {
  noMail();
  if (savedSmtpHost !== undefined) process.env.SMTP_HOST = savedSmtpHost;
  await cleanUp();
  await pool.end();
});

describe('temporary passwords', () => {
  test('generated passwords are strong, 10 characters, and free of look-alike characters', () => {
    const seen = new Set();
    for (let i = 0; i < 300; i++) {
      const p = generateTempPassword();
      expect(p).toHaveLength(10);
      expect(isStrongPassword(p)).toBe(true);
      expect(p).not.toMatch(/[0OIl1]/);
      seen.add(p);
    }
    expect(seen.size).toBeGreaterThan(290); // genuinely random, not a fixed value
  });

  test('when email is set up, the temporary password is emailed to the person and never shown to the admin', async () => {
    const u = await makeUser('teacher', 'emailed');
    fakeMail();
    const res = await admin.post(`/api/users/${u.id}/reset-password`).send({});
    expect(res.status).toBe(200);
    expect(res.body.emailed).toBe(true);
    expect(res.body.temporaryPassword).toBeUndefined();

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(u.email);
    const password = /\n\s{4}([A-Za-z0-9]{10})\n/.exec(sent[0].text)[1];
    expect(JSON.stringify(res.body)).not.toContain(password);
    expect(sent[0].html).toContain(password);

    expect((await login(u.email, u.password)).res.status).toBe(401);          // the old password stopped working
    const fresh = await login(u.email, password);
    expect(fresh.res.status).toBe(200);
    expect(fresh.res.body.user.mustChangePassword).toBe(true);                // and they must choose their own
    noMail();
  });

  test('if the email cannot be sent, nothing changes, so nobody is locked out', async () => {
    const u = await makeUser('teacher', 'unsent');
    mailer.setTransportForTests({ sendMail: async () => { throw Object.assign(new Error('Invalid login'), { code: 'EAUTH' }); } });
    const res = await admin.post(`/api/users/${u.id}/reset-password`).send({});
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('EMAIL_FAILED');
    expect(res.body.error.message).toMatch(/SMTP_USER/);
    expect((await login(u.email, u.password)).res.status).toBe(200);           // the old password still works
    noMail();
  });

  test('when email is not set up yet, the password is set and shown once so it can be passed on', async () => {
    const u = await makeUser('teacher', 'manual');
    noMail();
    const res = await admin.post(`/api/users/${u.id}/reset-password`).send({});
    expect(res.status).toBe(200);
    expect(res.body.emailed).toBe(false);
    expect(isStrongPassword(res.body.temporaryPassword)).toBe(true);
    expect((await login(u.email, res.body.temporaryPassword)).res.status).toBe(200);
  });

  test('a password typed in by the admin is ignored: the server always makes its own', async () => {
    const u = await makeUser('teacher', 'ignored');
    noMail();
    const res = await admin.post(`/api/users/${u.id}/reset-password`).send({ newPassword: 'Chosen123Pass' });
    expect(res.body.temporaryPassword).not.toBe('Chosen123Pass');
    expect((await login(u.email, 'Chosen123Pass')).res.status).toBe(401);
  });

  test('only administrators can reset a user\'s password', async () => {
    const u = await makeUser('teacher', 'target');
    const teacher = await loginAgent('otieno.odhiambo@githuraiprimary.ac.ke');
    expect((await teacher.post(`/api/users/${u.id}/reset-password`).send({})).status).toBe(403);
  });

  test('a class teacher\'s reset for a parent is emailed to the parent, and only for parents in their own class', async () => {
    const parent = await makeUser('parent', 'parent');
    const student = (await pool.query(`SELECT id FROM students WHERE class_id = (SELECT id FROM classes WHERE class_teacher_id = (SELECT id FROM users WHERE email = 'otieno.odhiambo@githuraiprimary.ac.ke')) LIMIT 1`)).rows[0].id;
    await pool.query('INSERT INTO parent_student (parent_id, student_id) VALUES ($1,$2)', [parent.id, student]);

    const teacher = await loginAgent('otieno.odhiambo@githuraiprimary.ac.ke');
    fakeMail();
    const res = await teacher.post(`/api/parents/${parent.id}/reset-password`).send({});
    expect(res.status).toBe(200);
    expect(res.body.emailed).toBe(true);
    expect(res.body.temporaryPassword).toBeUndefined();   // the teacher never sees the parent's password
    expect(sent[0].to).toBe(parent.email);

    const otherTeacher = await loginAgent('james.mwangi@githuraiprimary.ac.ke'); // class teacher of a different class
    expect((await otherTeacher.post(`/api/parents/${parent.id}/reset-password`).send({})).status).toBe(403);
    noMail();
  });
});

describe('deleting users', () => {
  let teacher, classId, subjectId, deletedAgent;

  beforeAll(async () => {
    const year = (await pool.query('SELECT academic_year_id FROM classes LIMIT 1')).rows[0].academic_year_id;
    classId = (await pool.query(`INSERT INTO classes (name, grade_level, academic_year_id) VALUES ($1,'Grade 4',$2) RETURNING id`, [`Test Class ${STAMP}`, year])).rows[0].id;
    subjectId = (await pool.query('SELECT subject_id FROM teacher_subjects LIMIT 1')).rows[0].subject_id;

    teacher = await makeUser('teacher', 'archived');
    await pool.query('UPDATE classes SET class_teacher_id = $1 WHERE id = $2', [teacher.id, classId]);
    await pool.query('INSERT INTO teacher_subjects (teacher_id, class_id, subject_id) VALUES ($1,$2,$3)', [teacher.id, classId, subjectId]);
    await pool.query(`INSERT INTO timetable_slots (teacher_id, class_id, subject_id, day_of_week, start_time, end_time) VALUES ($1,$2,$3,2,'08:00','08:40')`, [teacher.id, classId, subjectId]);
    deletedAgent = await loginAgent(teacher.email, teacher.password);   // signed in, and it leaves an audit entry behind
  });

  test('deleting closes the account at once and takes the person out of the live lists and links', async () => {
    const res = await admin.delete(`/api/users/${teacher.id}`);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/kept in Deleted Users/);

    const list = (await admin.get('/api/users')).body.users;
    expect(list.some((u) => u.id === teacher.id)).toBe(false);

    expect((await pool.query('SELECT class_teacher_id FROM classes WHERE id = $1', [classId])).rows[0].class_teacher_id).toBeNull();
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM teacher_subjects WHERE teacher_id = $1', [teacher.id])).rows[0].n).toBe(0);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM timetable_slots WHERE teacher_id = $1', [teacher.id])).rows[0].n).toBe(0);

    expect((await login(teacher.email, teacher.password)).res.status).toBe(401);              // looks like any wrong password
    expect((await login(teacher.email, teacher.password)).res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await deletedAgent.get('/api/auth/me')).status).toBe(401);                          // a session that was already open ends too
  });

  test('a deleted user can no longer be edited, reset or re-created with the same email', async () => {
    expect((await admin.patch(`/api/users/${teacher.id}`).send({ isActive: true })).status).toBe(404);
    expect((await admin.post(`/api/users/${teacher.id}/reset-password`).send({})).status).toBe(404);
    const again = await admin.post('/api/users').send({ fullName: 'Someone Else', email: teacher.email, role: 'teacher', password: 'Passw0rdA' });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/deleted user/);
  });

  test('the archive lists them with what is stored, and the data can be downloaded', async () => {
    const entry = (await admin.get('/api/users/archive')).body.users.find((u) => u.id === teacher.id);
    expect(entry).toMatchObject({ fullName: 'Test archived', email: teacher.email, role: 'teacher' });
    expect(entry.summary.classTeacherOf).toEqual([`Test Class ${STAMP}`]);
    expect(entry.summary.subjectAssignments).toBe(1);
    expect(entry.summary.timetableSlots).toBe(1);
    expect(entry.summary.counts.audit_entries).toBeGreaterThanOrEqual(1);

    const file = await admin.get(`/api/users/archive/${teacher.id}/export`);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toMatch(/attachment; filename="deleted-user-Test-archived\.json"/);
    expect(file.body.profile.email).toBe(teacher.email);
    expect(Array.isArray(file.body.activityTrail)).toBe(true);
    expect(file.body.activityTrail.some((a) => a.action === 'auth.login')).toBe(true);
    expect(JSON.stringify(file.body)).not.toMatch(/password_hash|\$2[aby]\$/);   // never exports the password hash
  });

  test('only administrators can see or use the archive', async () => {
    const t = await loginAgent('otieno.odhiambo@githuraiprimary.ac.ke');
    expect((await t.get('/api/users/archive')).status).toBe(403);
    expect((await t.post(`/api/users/archive/${teacher.id}/restore`)).status).toBe(403);
    expect((await t.delete(`/api/users/archive/${teacher.id}`).send({ confirm: 'DELETE' })).status).toBe(403);
    expect((await t.delete(`/api/users/${teacher.id}`)).status).toBe(403);
  });

  test('restoring brings the person back with their class, subjects and timetable, and they can sign in again', async () => {
    const res = await admin.post(`/api/users/archive/${teacher.id}/restore`);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/restored/);

    expect((await admin.get('/api/users')).body.users.some((u) => u.id === teacher.id)).toBe(true);
    expect((await admin.get('/api/users/archive')).body.users.some((u) => u.id === teacher.id)).toBe(false);
    expect((await pool.query('SELECT class_teacher_id FROM classes WHERE id = $1', [classId])).rows[0].class_teacher_id).toBe(teacher.id);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM teacher_subjects WHERE teacher_id = $1', [teacher.id])).rows[0].n).toBe(1);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM timetable_slots WHERE teacher_id = $1', [teacher.id])).rows[0].n).toBe(1);
    expect((await login(teacher.email, teacher.password)).res.status).toBe(200);
  });

  test('restoring leaves a class alone if someone else has become its class teacher in the meantime', async () => {
    await admin.delete(`/api/users/${teacher.id}`);
    const stand = await makeUser('teacher', 'standin');
    await pool.query('UPDATE classes SET class_teacher_id = $1 WHERE id = $2', [stand.id, classId]);
    const res = await admin.post(`/api/users/archive/${teacher.id}/restore`);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/another class teacher/);
    expect((await pool.query('SELECT class_teacher_id FROM classes WHERE id = $1', [classId])).rows[0].class_teacher_id).toBe(stand.id);
  });

  test('deleting permanently needs an explicit confirmation, and only works on someone already deleted', async () => {
    const active = await makeUser('teacher', 'stillhere');
    expect((await admin.delete(`/api/users/archive/${active.id}`).send({ confirm: 'DELETE' })).status).toBe(404); // not in the archive
    await admin.delete(`/api/users/${teacher.id}`);
    expect((await admin.delete(`/api/users/archive/${teacher.id}`)).status).toBe(400);                              // no confirmation
    expect((await admin.delete(`/api/users/archive/${teacher.id}`).send({ confirm: 'yes' })).status).toBe(400);
  });

  test('permanent delete erases their personal details but keeps the school\'s records, shown as "Deleted user"', async () => {
    const res = await admin.delete(`/api/users/archive/${teacher.id}`).send({ confirm: 'DELETE' });
    expect(res.status).toBe(200);

    const row = (await pool.query('SELECT full_name, email, phone, id_number, is_active, purged_at FROM users WHERE id = $1', [teacher.id])).rows[0];
    // they had signed in, so the audit log still refers to them: the row stays, with nothing personal left on it
    expect(row.full_name).toBe('Deleted user');
    expect(row.email).toMatch(/^deleted-[0-9a-f]{32}@deleted\.invalid$/);
    expect(row.phone).toBeNull();
    expect(row.is_active).toBe(false);
    expect(row.purged_at).not.toBeNull();
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM user_archive WHERE user_id = $1', [teacher.id])).rows[0].n).toBe(0);
    expect((await admin.get('/api/users/archive')).body.users.some((u) => u.id === teacher.id)).toBe(false);
    expect((await admin.get('/api/users')).body.users.some((u) => u.id === teacher.id)).toBe(false);
    expect((await login(teacher.email, teacher.password)).res.status).toBe(401);
    expect((await admin.delete(`/api/users/archive/${teacher.id}`).send({ confirm: 'DELETE' })).status).toBe(404); // already gone
  });

  test('someone with no history at all is removed completely', async () => {
    const nobody = await makeUser('teacher', 'nohistory');
    await admin.delete(`/api/users/${nobody.id}`);
    expect((await admin.delete(`/api/users/archive/${nobody.id}`).send({ confirm: 'DELETE' })).status).toBe(200);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM users WHERE id = $1', [nobody.id])).rows[0].n).toBe(0);
  });

  test('you cannot delete yourself, and the last active administrator can never be deleted', async () => {
    const me = (await pool.query(`SELECT id FROM users WHERE email = 'grace.wanjiru@githuraiprimary.ac.ke'`)).rows[0].id;
    const self = await admin.delete(`/api/users/${me}`);
    expect(self.status).toBe(400);
    expect(self.body.error.code).toBe('CANNOT_DELETE_SELF');

    // someone else (not an administrator) tries to remove the only administrator
    const finance = (await pool.query(`SELECT id FROM users WHERE email = 'susan.kariuki@githuraiprimary.ac.ke'`)).rows[0].id;
    const onlyAdmins = (await pool.query(`SELECT COUNT(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name IN ('super_admin','head_teacher','deputy_head_teacher') AND u.is_active AND u.deleted_at IS NULL`)).rows[0].n;
    if (onlyAdmins === 1) {
      await expect(archive.archiveUser({ userId: me, actorId: finance })).rejects.toMatchObject({ code: 'LAST_ADMIN' });
    }
  });
});
