// Who teaches what, and who decides.
//   - The head teacher / deputy / super admin choose a CLASS TEACHER. A class has one class teacher, and a
//     teacher can be class teacher of one class only.
//   - The SENIOR TEACHER chooses SUBJECT TEACHERS (the head teacher and deputy can too, as a fallback).
//     A teacher can teach several subjects in a class, and in different classes.
//   - Class teacher and subject teacher are different jobs: a class teacher registers learners and gets the
//     roster; a subject teacher sets assessments and enters marks for the subjects they are assigned.
// Works on classes and teachers it creates itself (names start "Test"), and removes them afterwards.
require('dotenv').config();
const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/config/db');

const STAMP = Date.now();
const created = [];
const login = async (email, password = 'Passw0rdA') => {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  return agent;
};
const loginDemo = (email) => login(email, 'Demo@2026');

let admin, senior, head, plainTeacher, finance, parent;
let year, subjects, termId, seq = 0;

const makeTeacher = async (label) => {
  const email = `test.${label}.${STAMP}.${++seq}@example.test`;
  const res = await admin.post('/api/users').send({ fullName: `Test ${label}`, email, role: 'teacher', password: 'Passw0rdA' });
  expect(res.status).toBe(201);
  created.push(res.body.user.id);
  return { id: res.body.user.id, email, name: `Test ${label}` };
};
const makeClass = async (label) => {
  const res = await admin.post('/api/classes').send({ name: `Test Class ${label} ${STAMP}`, gradeLevel: 'Grade 4', academicYearId: year });
  expect(res.status).toBe(201);
  return { id: res.body.class.id, name: res.body.class.name };
};
const classTeacherOf = async (classId) => (await pool.query('SELECT class_teacher_id FROM classes WHERE id = $1', [classId])).rows[0].class_teacher_id;

async function cleanUp() {
  const classIds = (await pool.query(`SELECT id FROM classes WHERE name LIKE 'Test Class %'`)).rows.map((r) => r.id);
  await pool.query(`DELETE FROM students WHERE admission_number LIKE 'TEST-TEACH-%'`);
  if (classIds.length) {
    await pool.query('DELETE FROM marks WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id = ANY($1::int[]))', [classIds]);
    await pool.query('DELETE FROM assessments WHERE class_id = ANY($1::int[])', [classIds]);
  }
  await pool.query(`DELETE FROM classes WHERE name LIKE 'Test Class %'`);
  const ids = (await pool.query(`SELECT id FROM users WHERE email LIKE 'test.%@example.test'`)).rows.map((r) => r.id);
  const all = [...new Set([...ids, ...created])];
  await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR entity_id = ANY($2::text[])', [all, all]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [all]);
}

beforeAll(async () => {
  await cleanUp();
  admin = await loginDemo('grace.wanjiru@githuraiprimary.ac.ke');
  senior = await loginDemo('james.mwangi@githuraiprimary.ac.ke');
  plainTeacher = await loginDemo('otieno.odhiambo@githuraiprimary.ac.ke');
  finance = await loginDemo('susan.kariuki@githuraiprimary.ac.ke');
  parent = await loginDemo('njeri.kamau@example.com');
  year = (await pool.query('SELECT academic_year_id FROM classes LIMIT 1')).rows[0].academic_year_id;
  subjects = (await pool.query('SELECT id, name FROM subjects ORDER BY id LIMIT 3')).rows;
  termId = (await pool.query('SELECT id FROM terms WHERE is_current = true LIMIT 1')).rows[0].id;
});
afterAll(async () => { await cleanUp(); await pool.end(); });

describe('class teachers: chosen by the head teacher, one per class, one class per teacher', () => {
  let a, b, t1, t2;
  beforeAll(async () => { a = await makeClass('A'); b = await makeClass('B'); t1 = await makeTeacher('ct1'); t2 = await makeTeacher('ct2'); });

  test('only the head teacher, deputy or super admin can choose a class teacher; the senior teacher cannot', async () => {
    const body = { teacherId: t1.id };
    expect((await senior.patch(`/api/classes/${a.id}/class-teacher`).send(body)).status).toBe(403);
    expect((await plainTeacher.patch(`/api/classes/${a.id}/class-teacher`).send(body)).status).toBe(403);
    expect((await finance.patch(`/api/classes/${a.id}/class-teacher`).send(body)).status).toBe(403);
    expect((await senior.delete(`/api/classes/${a.id}/class-teacher`)).status).toBe(403);
    expect((await admin.patch(`/api/classes/${a.id}/class-teacher`).send(body)).status).toBe(200);
    expect(await classTeacherOf(a.id)).toBe(t1.id);
  });

  test('a class has one class teacher: choosing another replaces the old one, and says so', async () => {
    const res = await admin.patch(`/api/classes/${a.id}/class-teacher`).send({ teacherId: t2.id });
    expect(res.status).toBe(200);
    expect(res.body.replacedTeacher).toMatchObject({ id: t1.id, name: t1.name });
    expect(await classTeacherOf(a.id)).toBe(t2.id);
    const listed = (await admin.get('/api/classes')).body.classes.find((c) => c.id === a.id);
    expect(listed.class_teacher_name).toBe(t2.name);
    expect(listed.class_teacher_classes_count).toBe(1);
    // choosing the same person again is harmless and replaces nobody
    const again = await admin.patch(`/api/classes/${a.id}/class-teacher`).send({ teacherId: t2.id });
    expect(again.status).toBe(200);
    expect(again.body.replacedTeacher).toBeNull();
  });

  test('a teacher can be class teacher of one class only, and the message says which', async () => {
    expect((await admin.patch(`/api/classes/${b.id}/class-teacher`).send({ teacherId: t1.id })).status).toBe(200);
    const second = await admin.patch(`/api/classes/${a.id}/class-teacher`).send({ teacherId: t1.id });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ALREADY_CLASS_TEACHER');
    expect(second.body.error.message).toContain(b.name);
    expect(second.body.error.message).toMatch(/one class only/);
    expect(await classTeacherOf(a.id)).toBe(t2.id); // nothing changed
  });

  test('the same rule applies when a class is created with a class teacher', async () => {
    const res = await admin.post('/api/classes').send({ name: `Test Class C ${STAMP}`, gradeLevel: 'Grade 4', academicYearId: year, classTeacherId: t1.id });
    expect(res.status).toBe(409);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM classes WHERE name = $1`, [`Test Class C ${STAMP}`])).rows[0].n).toBe(0);
  });

  test('taking a class teacher off a class lets that teacher take another class', async () => {
    const off = await admin.delete(`/api/classes/${b.id}/class-teacher`);
    expect(off.status).toBe(200);
    expect(off.body.message).toContain(t1.name);
    expect(await classTeacherOf(b.id)).toBeNull();
    expect((await admin.patch(`/api/classes/${a.id}/class-teacher`).send({ teacherId: t1.id })).status).toBe(200);
  });

  test('the person has to be a teacher, and the class has to exist', async () => {
    const financeUser = (await pool.query(`SELECT id FROM users WHERE email = 'susan.kariuki@githuraiprimary.ac.ke'`)).rows[0].id;
    expect((await admin.patch(`/api/classes/${b.id}/class-teacher`).send({ teacherId: financeUser })).status).toBe(422);
    expect((await admin.patch(`/api/classes/999999/class-teacher`).send({ teacherId: t2.id })).status).toBe(404);
  });
});

describe('subject teachers: chosen by the senior teacher, many subjects in many classes', () => {
  let a, b, t1, t2;
  beforeAll(async () => { a = await makeClass('SA'); b = await makeClass('SB'); t1 = await makeTeacher('st1'); t2 = await makeTeacher('st2'); });
  const assign = (who, teacher, cls, subject) => who.post('/api/classes/assign-teacher').send({ teacherId: teacher.id, classId: cls.id, subjectId: subject.id });

  test('the senior teacher can assign a teacher several subjects in one class and in different classes', async () => {
    expect((await assign(senior, t1, a, subjects[0])).status).toBe(201);
    expect((await assign(senior, t1, a, subjects[1])).status).toBe(201);   // a second subject in the same class
    expect((await assign(senior, t1, b, subjects[0])).status).toBe(201);   // the same subject in another class
    expect((await assign(senior, t1, b, subjects[2])).status).toBe(201);
    const mine = (await admin.get(`/api/classes/teachers/${t1.id}/assignments`)).body.assignments;
    expect(mine).toHaveLength(4);
    expect(new Set(mine.map((m) => m.class_id))).toEqual(new Set([a.id, b.id]));
  });

  test('assigning the same thing twice is harmless', async () => {
    const again = await assign(senior, t1, a, subjects[0]);
    expect(again.status).toBe(201);
    expect(again.body.assignment.alreadyAssigned).toBe(true);
    expect((await admin.get(`/api/classes/teachers/${t1.id}/assignments`)).body.assignments).toHaveLength(4);
  });

  test('the senior teacher can see the assignments and the list of teachers, and change or remove an assignment', async () => {
    const all = (await senior.get('/api/classes/assignments')).body.assignments;
    expect(all.length).toBeGreaterThanOrEqual(4);
    const teachers = (await senior.get('/api/classes/teachers')).body.teachers;
    expect(teachers.some((t) => t.id === t1.id)).toBe(true);
    const target = all.find((x) => x.teacher_id === t1.id && x.class_id === b.id && x.subject_id === subjects[2].id);
    expect((await senior.patch(`/api/classes/assign-teacher/${target.id}`).send({ teacherId: t2.id })).status).toBe(200);
    expect((await senior.delete(`/api/classes/assign-teacher/${target.id}`)).status).toBe(200);
  });

  test('the head teacher can assign subject teachers too, as a fallback', async () => {
    expect((await assign(admin, t2, a, subjects[1])).status).toBe(201);
  });

  test('an ordinary teacher, finance staff and parents cannot assign subject teachers or see the assignments', async () => {
    for (const who of [plainTeacher, finance, parent]) {
      expect((await assign(who, t2, a, subjects[0])).status).toBe(403);
      expect((await who.get('/api/classes/assignments')).status).toBe(403);
    }
    expect((await assign(request(app), t2, a, subjects[0])).status).toBe(401);
  });

  test('the senior teacher cannot create classes or subjects; that stays with the administrators', async () => {
    expect((await senior.post('/api/classes').send({ name: `Test Class X ${STAMP}`, gradeLevel: 'Grade 4', academicYearId: year })).status).toBe(403);
  });

  test('a class or subject that does not exist is refused with a clear message', async () => {
    expect((await senior.post('/api/classes/assign-teacher').send({ teacherId: t1.id, classId: 999999, subjectId: subjects[0].id })).status).toBe(422);
    expect((await senior.post('/api/classes/assign-teacher').send({ teacherId: t1.id, classId: a.id, subjectId: 999999 })).status).toBe(422);
  });
});

describe('class teacher and subject teacher are different jobs', () => {
  let cls, ct, st, both, ctAgent, stAgent, bothAgent;
  beforeAll(async () => {
    cls = await makeClass('Roles');
    ct = await makeTeacher('onlyclass');    // class teacher, no subjects
    st = await makeTeacher('onlysubject');  // subject teacher, not the class teacher
    both = await makeTeacher('bothroles');  // class teacher of another class AND a subject teacher here
    const other = await makeClass('RolesOther');
    await admin.patch(`/api/classes/${cls.id}/class-teacher`).send({ teacherId: ct.id });
    await admin.patch(`/api/classes/${other.id}/class-teacher`).send({ teacherId: both.id });
    await senior.post('/api/classes/assign-teacher').send({ teacherId: st.id, classId: cls.id, subjectId: subjects[0].id });
    await senior.post('/api/classes/assign-teacher').send({ teacherId: both.id, classId: cls.id, subjectId: subjects[1].id });
    await senior.post('/api/classes/assign-teacher').send({ teacherId: both.id, classId: cls.id, subjectId: subjects[2].id });
    ctAgent = await login(ct.email); stAgent = await login(st.email); bothAgent = await login(both.email);
    cls.other = other;
  });
  const learner = (n) => { const tag = `TEST-TEACH-${STAMP}-${n}`; return { admissionNumber: tag, fullName: `Test Learner ${n}`, birthCertificateNo: tag, classId: cls.id }; };
  const assessment = { subjectId: undefined, termId: undefined, name: 'Test CAT', maxMarks: 50 };

  test('the class teacher registers learners and gets the roster; a subject teacher does neither', async () => {
    expect((await ctAgent.post('/api/students').send(learner(1))).status).toBe(201);
    expect((await ctAgent.get(`/api/classes/${cls.id}/roster`)).status).toBe(200);
    expect((await stAgent.post('/api/students').send(learner(2))).status).toBe(403);
    expect((await stAgent.get(`/api/classes/${cls.id}/roster`)).status).toBe(403);
  });

  test('a subject teacher sets assessments for their subject; the class teacher cannot just because it is their class', async () => {
    const mine = { classId: cls.id, subjectId: subjects[0].id, termId, name: 'Test CAT', maxMarks: 50 };
    expect((await stAgent.post('/api/assessments').send(mine)).status).toBe(201);
    expect((await ctAgent.post('/api/assessments').send(mine)).status).toBe(403);                              // class teacher, not assigned the subject
    expect((await stAgent.post('/api/assessments').send({ ...mine, subjectId: subjects[1].id })).status).toBe(403); // a subject they are not assigned
  });

  test('a teacher can be class teacher of one class and a subject teacher in others at the same time', async () => {
    expect((await bothAgent.post('/api/assessments').send({ classId: cls.id, subjectId: subjects[1].id, termId, name: 'Test CAT', maxMarks: 50 })).status).toBe(201);
    expect((await bothAgent.post('/api/students').send(learner(3))).status).toBe(403); // class teacher elsewhere, only a subject teacher here
    expect((await bothAgent.post('/api/students').send({ ...learner(4), classId: cls.other.id })).status).toBe(201); // class teacher of their own class
  });

  test('"my classes" says which job the teacher does in each class', async () => {
    const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
    const ctRows = byId((await ctAgent.get('/api/classes/mine')).body.classes);
    expect(ctRows[cls.id]).toMatchObject({ is_class_teacher: true, is_subject_teacher: false, subjects: [] });

    const stRows = byId((await stAgent.get('/api/classes/mine')).body.classes);
    expect(stRows[cls.id]).toMatchObject({ is_class_teacher: false, is_subject_teacher: true, subjects: [subjects[0].name] });

    const bothRows = byId((await bothAgent.get('/api/classes/mine')).body.classes);
    expect(bothRows[cls.other.id]).toMatchObject({ is_class_teacher: true, is_subject_teacher: false });
    expect(bothRows[cls.id]).toMatchObject({ is_class_teacher: false, is_subject_teacher: true });
    expect(bothRows[cls.id].subjects).toEqual([subjects[1].name, subjects[2].name].sort());
  });
});
