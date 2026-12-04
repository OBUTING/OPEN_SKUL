// The school's own name/contact details: editable by admins, readable by everyone (the public
// site shows them), and used on PDFs and downloads. Uses the demo accounts like auth.test.js, and
// puts the saved profile back the way it found it so it leaves no trace in the dev database.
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

let original; // whatever profile row existed before the tests (if any)
beforeAll(async () => {
  const { rows } = await pool.query(`SELECT value FROM school_settings WHERE key = 'school_profile'`);
  original = rows[0] ? rows[0].value : null;
  await pool.query(`DELETE FROM school_settings WHERE key = 'school_profile'`); // start from a clean slate
});
afterAll(async () => {
  if (original) await pool.query(`UPDATE school_settings SET value = $1 WHERE key = 'school_profile'`, [JSON.stringify(original)]);
  else await pool.query(`DELETE FROM school_settings WHERE key = 'school_profile'`);
  await pool.end();
});

describe('school profile', () => {
  test('the public endpoint needs no login and always returns a name', async () => {
    const res = await request(app).get('/api/public/school');
    expect(res.status).toBe(200);
    expect(typeof res.body.school.name).toBe('string');
    expect(res.body.school.name.length).toBeGreaterThan(1);
  });

  test('an admin can change the name and the public endpoint reflects it straight away', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    const put = await admin.put('/api/settings/school').send({ name: 'Test Academy', motto: 'Testing well', email: 'hello@test.ac.ke' });
    expect(put.status).toBe(200);
    expect(put.body.school.name).toBe('Test Academy');
    expect(put.body.school.shortName).toBe('Test Academy'); // follows the full name when no short name is given

    const pub = await request(app).get('/api/public/school');
    expect(pub.body.school).toMatchObject({ name: 'Test Academy', motto: 'Testing well', email: 'hello@test.ac.ke' });
  });

  test('a short name left blank keeps following the school name when it is renamed', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    await admin.put('/api/settings/school').send({ name: 'First Name School' });
    const renamed = await admin.put('/api/settings/school').send({ name: 'Second Name School' });
    expect(renamed.body.school.shortName).toBe('Second Name School');
    expect(renamed.body.stored.shortName).toBeUndefined(); // nothing derived is saved
    const typed = await admin.put('/api/settings/school').send({ name: 'Second Name School', shortName: 'Second Name' });
    expect(typed.body.school.shortName).toBe('Second Name');
  });

  test('a partial update keeps the fields that were not sent', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    await admin.put('/api/settings/school').send({ name: 'Test Academy', motto: 'Testing well' });
    const res = await admin.put('/api/settings/school').send({ name: 'Test Academy', phone: '+254 700 111 222' });
    expect(res.body.school.motto).toBe('Testing well');
    expect(res.body.school.phone).toBe('+254 700 111 222');
  });

  test('rejects a missing/too-short name and a malformed email', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    expect((await admin.put('/api/settings/school').send({ name: 'A' })).status).toBe(422);
    expect((await admin.put('/api/settings/school').send({ motto: 'no name' })).status).toBe(422);
    expect((await admin.put('/api/settings/school').send({ name: 'Test Academy', email: 'nope' })).status).toBe(422);
  });

  test('teachers and logged-out visitors cannot change it', async () => {
    const teacher = await login('otieno.odhiambo@githuraiprimary.ac.ke');
    expect((await teacher.put('/api/settings/school').send({ name: 'Not Allowed' })).status).toBe(403);
    expect((await request(app).put('/api/settings/school').send({ name: 'Not Allowed' })).status).toBe(401);
  });
  test('footer links and WhatsApp numbers are tidied before they are saved, and shown on the public endpoint', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    const res = await admin.put('/api/settings/school').send({
      name: 'Test Academy', facebook: 'testacademy', instagram: '@test.academy', x: 'https://twitter.com/testacademy',
      whatsapp: '0712 345 678', whatsappLabel: 'Office', whatsapp2: '+254 733 111 222', whatsapp2Label: 'Admissions',
    });
    expect(res.status).toBe(200);
    expect(res.body.school).toMatchObject({
      facebook: 'https://www.facebook.com/testacademy',
      instagram: 'https://www.instagram.com/test.academy',
      x: 'https://twitter.com/testacademy',
      whatsapp: '254712345678', whatsappLabel: 'Office', whatsapp2: '254733111222', whatsapp2Label: 'Admissions',
    });
    const pub = await request(app).get('/api/public/school');
    expect(pub.body.school.whatsapp).toBe('254712345678');
    expect(pub.body.school.facebook).toBe('https://www.facebook.com/testacademy');
  });

  test('a wrong link or a bad number is refused with a message that says what to fix', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    const wrongSite = await admin.put('/api/settings/school').send({ name: 'Test Academy', facebook: 'https://instagram.com/x' });
    expect(wrongSite.status).toBe(422);
    expect(wrongSite.body.error.message).toMatch(/facebook\.com/);
    expect((await admin.put('/api/settings/school').send({ name: 'Test Academy', youtube: 'javascript:alert(1)' })).status).toBe(422);
    const badNumber = await admin.put('/api/settings/school').send({ name: 'Test Academy', whatsapp: '12345' });
    expect(badNumber.status).toBe(422);
    expect(badNumber.body.error.message).toMatch(/WhatsApp/);
  });

  test('clearing a footer box hides it again, and the other boxes are left alone', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    await admin.put('/api/settings/school').send({ name: 'Test Academy', facebook: 'testacademy', whatsapp: '0712 345 678' });
    const res = await admin.put('/api/settings/school').send({ name: 'Test Academy', facebook: '' });
    expect(res.body.school.facebook).toBe('');
    expect(res.body.school.whatsapp).toBe('254712345678');
  });
  test('the primary colour is checked, tidied, turned into a theme, and served as a stylesheet every page can load', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    const ok = await admin.put('/api/settings/school').send({ name: 'Test Academy', primaryColor: '1E40AF' });
    expect(ok.status).toBe(200);
    expect(ok.body.school.primaryColor).toBe('#1e40af');
    expect(ok.body.school.theme).toMatchObject({ forest: '#1e40af', forestDark: '#142a72' });

    const css = await request(app).get('/theme.css'); // no login needed: it is part of the public website
    expect(css.status).toBe(200);
    expect(css.headers['content-type']).toMatch(/text\/css/);
    expect(css.text).toContain('--forest:#1e40af');
    expect(css.text).toContain('--forest-dark:#142a72');

    const pub = await request(app).get('/api/public/school');
    expect(pub.body.school.theme.forest).toBe('#1e40af');
  });

  test('a colour that is too light, or not a colour, is refused with a message that says how to fix it', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    const light = await admin.put('/api/settings/school').send({ name: 'Test Academy', primaryColor: '#FFD54F' });
    expect(light.status).toBe(422);
    expect(light.body.error.message).toMatch(/too light/);
    expect(light.body.error.message).toMatch(/#[0-9A-F]{6}/);
    expect((await admin.put('/api/settings/school').send({ name: 'Test Academy', primaryColor: 'blue' })).status).toBe(422);
  });

  test('going back to the default clears the theme', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    await admin.put('/api/settings/school').send({ name: 'Test Academy', primaryColor: '#7A1F2B' });
    const res = await admin.put('/api/settings/school').send({ name: 'Test Academy', primaryColor: '' });
    expect(res.body.school.primaryColor).toBe('');
    expect(res.body.school.theme).toBeNull();
    expect((await request(app).get('/theme.css')).text).not.toContain('--forest:');
  });

  test('the settings page is offered a list of suggested colours', async () => {
    const admin = await login('grace.wanjiru@githuraiprimary.ac.ke');
    const res = await admin.get('/api/settings/school');
    expect(res.body.colorPresets.length).toBeGreaterThanOrEqual(6);
    expect(res.body.colorPresets[0]).toMatchObject({ name: expect.any(String), value: expect.stringMatching(/^#[0-9A-F]{6}$/) });
  });
});
