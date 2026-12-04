// Who may register a learner into which class:
//   - a teacher: only into a class where they are the class teacher
//   - the head teacher, deputy and super admin: into any class
// Uses the demo accounts from `npm run seed`; learners it creates are removed afterwards.
require('dotenv').config();
const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/config/db');

const PASSWORD = 'Demo@2026';
const login = async (email) => {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  return agent;
};
let counter = 0;
const learner = (classId, extra = {}) => {
  counter++;
  const tag = `TEST-REG-${Date.now()}-${counter}`;
  return { admissionNumber: tag, fullName: `Test Learner ${counter}`, birthCertificateNo: tag, classId, ...extra };
};

let ownClass, subjectOnlyClass, otherTeachersClass, unrelatedClass, createdClass;

beforeAll(async () => {
  const otieno = (await pool.query(`SELECT id FROM users WHERE email = 'otieno.odhiambo@githuraiprimary.ac.ke'`)).rows[0].id;
  const james = (await pool.query(`SELECT id FROM users WHERE email = 'james.mwangi@githuraiprimary.ac.ke'`)).rows[0].id;
  ownClass = (await pool.query('SELECT id FROM classes WHERE class_teacher_id = $1 LIMIT 1', [otieno])).rows[0].id;
  // a class where Otieno teaches a subject but is NOT the class teacher
  subjectOnlyClass = (await pool.query(
    `SELECT ts.class_id FROM teacher_subjects ts JOIN classes c ON c.id = ts.class_id
     WHERE ts.teacher_id = $1 AND c.class_teacher_id IS DISTINCT FROM $1 LIMIT 1`, [otieno])).rows[0].class_id;
  otherTeachersClass = (await pool.query('SELECT id FROM classes WHERE class_teacher_id = $1 LIMIT 1', [james])).rows[0].id;
  // a class that has nothing to do with Otieno or James. A freshly seeded database has only three classes, so make one.
  const spare = await pool.query(`SELECT id FROM classes WHERE id NOT IN ($1,$2,$3) ORDER BY id LIMIT 1`, [ownClass, subjectOnlyClass, otherTeachersClass]);
  if (spare.rows[0]) {
    unrelatedClass = spare.rows[0].id;
  } else {
    const year = (await pool.query('SELECT academic_year_id FROM classes WHERE id = $1', [ownClass])).rows[0].academic_year_id;
    unrelatedClass = (await pool.query(`INSERT INTO classes (name, grade_level, academic_year_id) VALUES ($1, 'Grade 3', $2) RETURNING id`, [`Test Class Spare ${Date.now()}`, year])).rows[0].id;
    createdClass = unrelatedClass;
  }
});
afterAll(async () => {
  await pool.query(`DELETE FROM students WHERE admission_number LIKE 'TEST-REG-%'`);
  if (createdClass) await pool.query('DELETE FROM classes WHERE id = $1', [createdClass]);
  await pool.end();
});

describe('registering learners', () => {
  test('a class teacher can register a learner into their own class', async () => {
    const teacher = await login('otieno.odhiambo@githuraiprimary.ac.ke');
    const res = await teacher.post('/api/students').send(learner(ownClass));
    expect(res.status).toBe(201);
    expect(res.body.student.class_id).toBe(ownClass);
  });

  test('a teacher cannot register a learner into a class they only teach a subject in', async () => {
    const teacher = await login('otieno.odhiambo@githuraiprimary.ac.ke');
    const res = await teacher.post('/api/students').send(learner(subjectOnlyClass));
    expect(res.status).toBe(403);
  });

  test('a teacher cannot register a learner into another teacher\'s class, or one that has nothing to do with them', async () => {
    const teacher = await login('otieno.odhiambo@githuraiprimary.ac.ke');
    expect((await teacher.post('/api/students').send(learner(otherTeachersClass))).status).toBe(403);
    expect((await teacher.post('/api/students').send(learner(unrelatedClass))).status).toBe(403);
  });

  test('the same rule holds for a senior teacher', async () => {
    const senior = await login('james.mwangi@githuraiprimary.ac.ke');
    expect((await senior.post('/api/students').send(learner(otherTeachersClass))).status).toBe(201); // his own class
    expect((await senior.post('/api/students').send(learner(ownClass))).status).toBe(403);           // Otieno's class
  });

  test('the head teacher can register a learner into any class', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    for (const classId of [ownClass, subjectOnlyClass, otherTeachersClass, unrelatedClass]) {
      const res = await admin.post('/api/students').send(learner(classId));
      expect(res.status).toBe(201);
      expect(res.body.student.class_id).toBe(classId);
    }
  });

  test('only an administrator can admit an applicant from the admissions inbox', async () => {
    const teacher = await login('otieno.odhiambo@githuraiprimary.ac.ke');
    const res = await teacher.post('/api/students').send(learner(ownClass, { admissionEnquiryId: '11111111-1111-4111-8111-111111111111' }));
    expect(res.status).toBe(403);
  });

  test('parents, finance staff and visitors cannot register learners', async () => {
    const parent = await login('njeri.kamau@example.com');
    const finance = await login('susan.kariuki@githuraiprimary.ac.ke');
    expect((await parent.post('/api/students').send(learner(ownClass))).status).toBe(403);
    expect((await finance.post('/api/students').send(learner(ownClass))).status).toBe(403);
    expect((await request(app).post('/api/students').send(learner(ownClass))).status).toBe(401);
  });

  test('a class has to be chosen, and it has to exist', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    const noClass = learner(ownClass); delete noClass.classId;
    expect((await admin.post('/api/students').send(noClass)).status).toBe(422);
    expect((await admin.post('/api/students').send(learner(999999))).status).toBe(422);
  });
});
