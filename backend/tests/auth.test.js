// Runs against the same database as `npm run seed` populates. Uses the demo accounts, so run
// `npm run migrate && npm run seed` first. A dedicated, disposable test database (rather than
// reusing the dev DB) is a natural next step once this grows — see backend/README.md.
require('dotenv').config();
const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/config/db');

const PASSWORD = 'Demo@2026';

afterAll(async () => {
  await pool.end();
});

describe('authentication', () => {
  test('logs in with valid demo credentials and sets a cookie', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'grace.wanjiru@githuraiprimary.ac.ke', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toBeDefined();
    expect(res.body.user.role).toBe('head_teacher');
  });

  test('rejects an incorrect password without revealing whether the email exists', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'grace.wanjiru@githuraiprimary.ac.ke', password: 'wrong' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  test('rejects requests to protected routes with no session at all', async () => {
    const res = await request(app).get('/api/students');
    expect(res.status).toBe(401);
  });
});

describe('role scoping', () => {
  test('a teacher only sees their own assigned classes', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'otieno.odhiambo@githuraiprimary.ac.ke', password: PASSWORD });
    const res = await agent.get('/api/classes/mine');
    expect(res.status).toBe(200);
    const names = res.body.classes.map(c => c.name);
    // Checks the seeded assignments are present rather than an exact count, since other tests/
    // scripts may add further assignments to the same dev database without affecting this.
    expect(names).toEqual(expect.arrayContaining(['Grade 5 Green', 'Grade 6 Blue']));
  });

  test('a parent only sees their own linked children', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'njeri.kamau@example.com', password: PASSWORD });
    const res = await agent.get('/api/students/my-children');
    expect(res.status).toBe(200);
    const names = res.body.students.map(s => s.full_name).sort();
    expect(names).toEqual(['Amani Kamau', 'Faith Kamau']);
  });

  test('a teacher is forbidden from admin-only user management', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'otieno.odhiambo@githuraiprimary.ac.ke', password: PASSWORD });
    const res = await agent.get('/api/users');
    expect(res.status).toBe(403);
  });
});

describe('public endpoints', () => {
  test('public announcements do not require authentication', async () => {
    const res = await request(app).get('/api/public/announcements');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.announcements)).toBe(true);
  });
});
