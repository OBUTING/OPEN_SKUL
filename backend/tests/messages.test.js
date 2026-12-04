// Staff messaging.
//   - the administration sees class teachers and subject teachers separately, and can write to each, or to all of a group
//   - a class teacher writes to the administration and to the teachers of their own class
//   - a subject teacher writes to the administration and to the class teachers of the classes they teach in
//   - two teachers with no such link cannot write to each other, parents and finance staff cannot use messaging at all,
//     and nobody can read a conversation they are not part of (not even the head teacher)
// Everything it creates (names start "Test", messages start "TEST-MSG-") is removed afterwards.
require('dotenv').config();
const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/config/db');

const STAMP = Date.now();
let n = 0;
const MSG = (text = '') => `TEST-MSG-${STAMP}-${++n} ${text}`.trim();
const login = async (email, password = 'Passw0rdA') => {
  const a = request.agent(app);
  const r = await a.post('/api/auth/login').send({ email, password });
  if (r.status !== 200) throw new Error(`login failed for ${email}`);
  return a;
};
const demo = (email) => login(email, 'Demo@2026');

let admin, senior, otieno, finance, parent;
let ct, st, ot, off;               // test teachers: class teacher, subject teacher, unrelated, disabled
let ctA, stA, otA;                 // their sessions
let classM1, classM2, subjectId, ids = {};
const created = [];

const makeTeacher = async (label) => {
  const email = `test.msg.${label}.${STAMP}@example.test`;
  const res = await admin.post('/api/users').send({ fullName: `Test ${label}`, email, role: 'teacher', password: 'Passw0rdA' });
  expect(res.status).toBe(201);
  created.push(res.body.user.id);
  return { id: res.body.user.id, email, name: `Test ${label}` };
};
const makeClass = async (label) => {
  const year = (await pool.query('SELECT academic_year_id FROM classes LIMIT 1')).rows[0].academic_year_id;
  const r = await admin.post('/api/classes').send({ name: `Test Class ${label} ${STAMP}`, gradeLevel: 'Grade 4', academicYearId: year });
  expect(r.status).toBe(201);
  return { id: r.body.class.id, name: r.body.class.name };
};
const section = (contacts, key) => contacts.sections.find((s) => s.key === key);
const contactsOf = async (agent) => (await agent.get('/api/messages/contacts')).body;
const send = (agent, userId, body) => agent.post(`/api/messages/direct/${userId}`).send({ body });
const unread = async (agent) => (await agent.get('/api/messages/unread-count')).body.unread;

async function cleanUp() {
  await pool.query(`DELETE FROM messages WHERE body LIKE 'TEST-MSG-%'`);
  const users = (await pool.query(`SELECT id FROM users WHERE email LIKE 'test.msg.%@example.test' OR email LIKE 'deleted-%@deleted.invalid'`)).rows.map((r) => r.id);
  const all = [...new Set([...users, ...created])];
  await pool.query('DELETE FROM message_threads WHERE kind = $1 AND (user_a = ANY($2::uuid[]) OR user_b = ANY($2::uuid[]))', ['direct', all]);
  await pool.query(`DELETE FROM classes WHERE name LIKE 'Test Class %'`);
  await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR entity_id = ANY($2::text[])', [all, all]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [all]);
}

beforeAll(async () => {
  await cleanUp();
  admin = await demo('grace.wanjiru@githuraiprimary.ac.ke');
  senior = await demo('james.mwangi@githuraiprimary.ac.ke');
  otieno = await demo('otieno.odhiambo@githuraiprimary.ac.ke');
  finance = await demo('susan.kariuki@githuraiprimary.ac.ke');
  parent = await demo('njeri.kamau@example.com');
  for (const [k, e] of [['grace', 'grace.wanjiru'], ['james', 'james.mwangi'], ['otieno', 'otieno.odhiambo'], ['susan', 'susan.kariuki'], ['njeri', 'njeri.kamau']]) {
    ids[k] = (await pool.query(`SELECT id FROM users WHERE email LIKE $1`, [`${e}@%`])).rows[0].id;
  }
  classM1 = await makeClass('M1');
  ct = await makeTeacher('ctm'); st = await makeTeacher('stm'); ot = await makeTeacher('otm'); off = await makeTeacher('offm');
  await admin.patch(`/api/classes/${classM1.id}/class-teacher`).send({ teacherId: ct.id });
  subjectId = (await pool.query('SELECT id FROM subjects ORDER BY id LIMIT 1')).rows[0].id;
  await admin.post('/api/classes/assign-teacher').send({ teacherId: st.id, classId: classM1.id, subjectId });
  ctA = await login(ct.email); stA = await login(st.email); otA = await login(ot.email);
  await admin.patch(`/api/users/${off.id}`).send({ isActive: false });
});
afterAll(async () => { await cleanUp(); await pool.end(); });

describe('who can use messaging', () => {
  test('only staff: parents, finance staff and visitors are turned away', async () => {
    for (const path of ['/api/messages/contacts', '/api/messages/unread-count', '/api/messages/conversation?group=all_teachers']) {
      expect((await request(app).get(path)).status).toBe(401);
      expect((await parent.get(path)).status).toBe(403);
      expect((await finance.get(path)).status).toBe(403);
    }
    expect((await send(parent, ids.grace, MSG())).status).toBe(403);
    expect((await finance.post('/api/messages/groups/all_teachers').send({ body: MSG() })).status).toBe(403);
  });
});

describe('what each person sees', () => {
  test('the administration sees class teachers and subject teachers separately, and both broadcast channels', async () => {
    const c = await contactsOf(admin);
    const groups = section(c, 'groups').items;
    expect(groups.map((g) => g.key).sort()).toEqual(['all_teachers', 'class_teachers']);
    expect(groups.every((g) => g.canPost && g.members >= 1)).toBe(true);

    const classTeachers = section(c, 'classTeachers').items;
    expect(classTeachers.find((p) => p.id === ct.id).detail).toContain(classM1.name);
    expect(classTeachers.some((p) => p.id === ids.otieno)).toBe(true);
    expect(classTeachers.some((p) => p.id === st.id)).toBe(false);          // a subject teacher is not listed as a class teacher

    const teachers = section(c, 'teachers').items;
    expect(teachers.some((p) => p.id === st.id)).toBe(true);
    expect(teachers.some((p) => p.id === ct.id)).toBe(false);               // this class teacher teaches no subjects

    expect(section(c, 'otherStaff').items.some((p) => p.id === ot.id)).toBe(true);   // no class and no subject yet
    const everyone = c.sections.flatMap((s) => s.items).filter((i) => i.kind === 'user').map((i) => i.id);
    expect(everyone).not.toContain(ids.grace);                               // not yourself
    expect(everyone).not.toContain(ids.susan);                               // finance staff are not part of this
    expect(everyone).not.toContain(ids.njeri);                               // nor parents
    expect(everyone).not.toContain(off.id);                                  // nor a disabled account
  });

  test('a class teacher sees the administration and the teachers of their own class', async () => {
    const c = await contactsOf(ctA);
    expect(section(c, 'groups').items.map((g) => g.key).sort()).toEqual(['all_teachers', 'class_teachers']);
    expect(section(c, 'groups').items.every((g) => !g.canPost)).toBe(true);
    expect(section(c, 'administration').items.some((p) => p.id === ids.grace)).toBe(true);
    const mine = section(c, 'myTeachers').items;
    expect(mine.map((p) => p.id)).toEqual([st.id]);
    expect(mine[0].detail).toContain(classM1.name);
    expect(c.sections.flatMap((s) => s.items).some((i) => i.id === ot.id)).toBe(false);
  });

  test('a subject teacher sees the administration and the class teachers of the classes they teach in', async () => {
    const c = await contactsOf(stA);
    expect(section(c, 'groups').items.map((g) => g.key)).toEqual(['all_teachers']);   // not the class teachers' channel
    expect(section(c, 'myClassTeachers').items.map((p) => p.id)).toEqual([ct.id]);
    expect(section(c, 'myTeachers')).toBeUndefined();
    expect(section(c, 'administration').items.length).toBeGreaterThan(0);
  });

  test('a teacher with no class or subject yet sees only the administration (and the senior teacher)', async () => {
    const c = await contactsOf(otA);
    const people = c.sections.filter((s) => s.key !== 'groups').flatMap((s) => s.items).map((i) => i.id);
    expect(people).toEqual(expect.arrayContaining([ids.grace, ids.james]));
    expect(people).not.toContain(ct.id);
    expect(people).not.toContain(st.id);
  });

  test('the senior teacher, who assigns subject teachers, sees every class teacher and teacher too', async () => {
    const c = await contactsOf(senior);
    expect(section(c, 'classTeachers').items.some((p) => p.id === ct.id)).toBe(true);
    expect(section(c, 'teachers').items.some((p) => p.id === st.id)).toBe(true);
    expect(section(c, 'administration').items.some((p) => p.id === ids.grace)).toBe(true);
  });
});

describe('writing to one person', () => {
  test('the administration and teachers can write to each other, both ways', async () => {
    expect((await send(admin, ct.id, MSG('hello class teacher'))).status).toBe(201);
    expect((await send(ctA, ids.grace, MSG('reply'))).status).toBe(201);
    expect((await send(admin, st.id, MSG('hello subject teacher'))).status).toBe(201);
    expect((await send(stA, ids.grace, MSG('reply'))).status).toBe(201);
    expect((await send(otA, ids.grace, MSG('from an unassigned teacher'))).status).toBe(201);
  });

  test('a class teacher and the subject teachers of their class can write to each other', async () => {
    expect((await send(ctA, st.id, MSG('about your lessons'))).status).toBe(201);
    expect((await send(stA, ct.id, MSG('noted'))).status).toBe(201);
  });

  test('two teachers with no link cannot, and the senior teacher can write to any teacher', async () => {
    expect((await send(stA, ot.id, MSG())).status).toBe(403);
    expect((await send(otA, st.id, MSG())).status).toBe(403);
    expect((await send(ctA, ot.id, MSG())).status).toBe(403);
    expect((await send(otieno, ct.id, MSG())).status).toBe(403);          // another class's teacher
    expect((await send(senior, ot.id, MSG('from the senior teacher'))).status).toBe(201);
    expect((await send(otA, ids.james, MSG('to the senior teacher'))).status).toBe(201);
  });

  test('not to parents, finance staff, a disabled account, oneself or someone who does not exist', async () => {
    expect((await send(admin, ids.njeri, MSG())).status).toBe(403);
    expect((await send(admin, ids.susan, MSG())).status).toBe(403);
    expect((await send(admin, off.id, MSG())).status).toBe(403);
    expect((await send(admin, ids.grace, MSG())).status).toBe(400);
    expect((await send(admin, '11111111-1111-4111-8111-111111111111', MSG())).status).toBe(404);
  });

  test('the message has to say something, and not too much', async () => {
    expect((await send(admin, ct.id, '')).status).toBe(422);
    expect((await send(admin, ct.id, '   \n  ')).status).toBe(422);
    expect((await send(admin, ct.id, `TEST-MSG-${STAMP}-long ${'x'.repeat(4001)}`)).status).toBe(422);
    expect((await send(admin, ct.id, `TEST-MSG-${STAMP}-max ${'x'.repeat(4000 - `TEST-MSG-${STAMP}-max `.length)}`)).status).toBe(201);
  });
});

describe('conversations and unread counts', () => {
  test('the other person sees a new message as unread, with a preview, until they open the conversation', async () => {
    const before = await unread(ctA);
    const text = MSG('please send the attendance summary');
    const sent = await send(admin, ct.id, text);
    expect(sent.status).toBe(201);
    expect(sent.body.message).toMatchObject({ body: text, sender_name: expect.any(String) });
    expect(await unread(ctA)).toBe(before + 1);

    const entry = section(await contactsOf(ctA), 'administration').items.find((p) => p.id === ids.grace);
    expect(entry.unread).toBeGreaterThan(0);
    expect(entry.last.text).toContain('please send the attendance summary');

    const convo = (await ctA.get(`/api/messages/conversation?userId=${ids.grace}`)).body;
    expect(convo).toMatchObject({ kind: 'direct', title: expect.any(String), canReply: true });
    expect(convo.messages[convo.messages.length - 1].body).toBe(text);
    const read = await ctA.post(`/api/messages/threads/${convo.threadId}/read`);
    expect(read.status).toBe(200);
    // reading one conversation clears that conversation only: the total drops by exactly what it held
    expect(await unread(ctA)).toBe(before + 1 - entry.unread);
    expect(section(await contactsOf(ctA), 'administration').items.find((p) => p.id === ids.grace).unread).toBe(0);
  });

  test('both people see the same conversation, in order, and a reply shows up as unread for the sender', async () => {
    const a = (await admin.get(`/api/messages/conversation?userId=${ct.id}`)).body;
    const b = (await ctA.get(`/api/messages/conversation?userId=${ids.grace}`)).body;
    expect(a.threadId).toBe(b.threadId);
    expect(a.messages.map((m) => m.id)).toEqual(b.messages.map((m) => m.id));
    const times = a.messages.map((m) => new Date(m.created_at).getTime());
    expect(times).toEqual([...times].sort((x, y) => x - y));

    await admin.post(`/api/messages/threads/${a.threadId}/read`);
    const adminBefore = await unread(admin);
    expect((await send(ctA, ids.grace, MSG('done, sent it'))).status).toBe(201);
    expect(await unread(admin)).toBe(adminBefore + 1);
    const entry = section(await contactsOf(admin), 'classTeachers').items.find((p) => p.id === ct.id);
    expect(entry.unread).toBe(1);
    expect(entry.last).toMatchObject({ mine: false });
  });

  test('long conversations are paged: older messages with ?before, new ones with ?after', async () => {
    for (let i = 1; i <= 5; i++) await send(admin, st.id, MSG(`page ${i}`));
    const latest = (await admin.get(`/api/messages/conversation?userId=${st.id}&limit=2`)).body;
    expect(latest.messages).toHaveLength(2);
    expect(latest.hasMore).toBe(true);
    const older = (await admin.get(`/api/messages/conversation?userId=${st.id}&limit=2&before=${encodeURIComponent(latest.messages[0].created_at)}`)).body;
    expect(older.messages).toHaveLength(2);
    expect(new Date(older.messages[1].created_at) <= new Date(latest.messages[0].created_at)).toBe(true);
    const newer = (await admin.get(`/api/messages/conversation?userId=${st.id}&after=${encodeURIComponent(latest.messages[0].created_at)}`)).body;
    expect(newer.messages.map((m) => m.id)).toContain(latest.messages[1].id);
  });

  test('a conversation can be opened before anything has been said, if you are allowed to write', async () => {
    const fresh = (await admin.get(`/api/messages/conversation?userId=${off.id}`));   // disabled: cannot be messaged
    expect(fresh.status).toBe(403);
    const t = await makeTeacher('freshm');
    const ok = (await admin.get(`/api/messages/conversation?userId=${t.id}`)).body;
    expect(ok).toMatchObject({ threadId: null, messages: [], canReply: true, title: t.name });
  });
});

describe('privacy', () => {
  test('nobody can read, or mark as read, a conversation they are not part of, not even the head teacher', async () => {
    await send(ctA, st.id, MSG('between the class teacher and the subject teacher'));
    const thread = (await ctA.get(`/api/messages/conversation?userId=${st.id}`)).body.threadId;
    expect((await admin.get(`/api/messages/conversation?threadId=${thread}`)).status).toBe(403);
    expect((await otA.get(`/api/messages/conversation?threadId=${thread}`)).status).toBe(403);
    expect((await otA.post(`/api/messages/threads/${thread}/read`)).status).toBe(403);
    expect((await stA.get(`/api/messages/conversation?threadId=${thread}`)).status).toBe(200);
    // looking someone up by name only ever shows YOUR conversation with them
    const mine = (await admin.get(`/api/messages/conversation?userId=${ct.id}`)).body;
    expect(mine.messages.every((m) => [ids.grace, ct.id].includes(m.sender_id))).toBe(true);
    expect((await admin.get('/api/messages/conversation?threadId=11111111-1111-4111-8111-111111111111')).status).toBe(404);
  });

  test('an id that is not an id, or a request that names nothing, is a clear refusal and never a crash', async () => {
    expect((await admin.get('/api/messages/conversation?threadId=not-an-id')).status).toBe(404);
    expect((await admin.get('/api/messages/conversation?userId=not-an-id')).status).toBe(404);
    expect((await admin.get('/api/messages/conversation')).status).toBe(422);
    expect((await admin.post('/api/messages/threads/not-an-id/read')).status).toBe(404);
    expect((await send(admin, 'not-an-id', MSG())).status).toBe(404);
    expect((await admin.get('/api/messages/conversation?group=nobody')).status).toBe(404);
  });

  test('messages are shown exactly as written: nothing is interpreted as markup on the server', async () => {
    const text = MSG('<img src=x onerror=alert(1)> & <b>bold</b>');
    expect((await send(admin, ct.id, text)).status).toBe(201);
    const convo = (await ctA.get(`/api/messages/conversation?userId=${ids.grace}`)).body;
    expect(convo.messages[convo.messages.length - 1].body).toBe(text);
  });
});

describe('broadcast channels', () => {
  test('the administration posts to all class teachers: class teachers see it, subject teachers do not', async () => {
    const text = MSG('class teachers: reports are due on Friday');
    const post = await admin.post('/api/messages/groups/class_teachers').send({ body: text });
    expect(post.status).toBe(201);
    expect(post.body.recipients).toBeGreaterThanOrEqual(3);          // Otieno, James and the test class teacher at least

    const seen = (await ctA.get('/api/messages/conversation?group=class_teachers')).body;
    expect(seen).toMatchObject({ kind: 'group', title: 'All class teachers', canReply: false });
    expect(seen.messages[seen.messages.length - 1].body).toBe(text);
    expect((await stA.get('/api/messages/conversation?group=class_teachers')).status).toBe(403);
    expect((await otA.get('/api/messages/conversation?group=class_teachers')).status).toBe(403);
    expect((await otieno.get('/api/messages/conversation?group=class_teachers')).status).toBe(200);
  });

  test('a message to all teachers reaches every teacher, with unread counts that clear when read', async () => {
    const before = [await unread(ctA), await unread(stA), await unread(otA)];
    const text = MSG('all teachers: staff meeting at 4pm');
    expect((await admin.post('/api/messages/groups/all_teachers').send({ body: text })).status).toBe(201);
    expect(await unread(ctA)).toBe(before[0] + 1);
    expect(await unread(stA)).toBe(before[1] + 1);
    expect(await unread(otA)).toBe(before[2] + 1);
    const convo = (await stA.get('/api/messages/conversation?group=all_teachers')).body;
    await stA.post(`/api/messages/threads/${convo.threadId}/read`);
    expect(await unread(stA)).toBe(before[1]);
  });

  test('only the administration can post to a group; teachers reply privately instead', async () => {
    expect((await ctA.post('/api/messages/groups/class_teachers').send({ body: MSG() })).status).toBe(403);
    expect((await senior.post('/api/messages/groups/all_teachers').send({ body: MSG() })).status).toBe(403);
    expect((await admin.post('/api/messages/groups/nobody').send({ body: MSG() })).status).toBe(404);
    expect((await admin.post('/api/messages/groups/all_teachers').send({ body: '' })).status).toBe(422);
  });

  test('a teacher who becomes a class teacher joins the class teachers\' channel by themselves', async () => {
    expect((await otA.get('/api/messages/conversation?group=class_teachers')).status).toBe(403);
    classM2 = await makeClass('M2');
    await admin.patch(`/api/classes/${classM2.id}/class-teacher`).send({ teacherId: ot.id });
    expect((await otA.get('/api/messages/conversation?group=class_teachers')).status).toBe(200);
    expect(section(await contactsOf(otA), 'groups').items.map((g) => g.key).sort()).toEqual(['all_teachers', 'class_teachers']);
  });

  test('the audit log records that a broadcast happened, but never what it said', async () => {
    const rows = (await pool.query(`SELECT details::text AS d FROM audit_logs WHERE action = 'message.broadcast' AND created_at > now() - interval '5 minutes'`)).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => !r.d.includes('TEST-MSG'))).toBe(true);
  });
});

describe('when someone is deleted', () => {
  test('a deleted teacher disappears from the lists and cannot be written to; their old messages stay readable', async () => {
    const thread = (await admin.get(`/api/messages/conversation?userId=${st.id}`)).body.threadId;
    expect((await admin.delete(`/api/users/${st.id}`)).status).toBe(200);
    const everyone = (await contactsOf(admin)).sections.flatMap((s) => s.items).map((i) => i.id);
    expect(everyone).not.toContain(st.id);
    expect((await send(admin, st.id, MSG())).status).toBe(403);
    const old = await admin.get(`/api/messages/conversation?threadId=${thread}`);
    expect(old.status).toBe(200);
    expect(old.body.messages.length).toBeGreaterThan(0);
    expect(old.body.canReply).toBe(false);
    expect((await admin.post(`/api/users/archive/${st.id}/restore`)).status).toBe(200);
    expect((await send(admin, st.id, MSG('welcome back'))).status).toBe(201);
  });

  test('deleting someone permanently keeps their messages, shown as coming from "Deleted user"', async () => {
    const thread = (await admin.get(`/api/messages/conversation?userId=${ct.id}`)).body.threadId;
    await admin.delete(`/api/users/${ct.id}`);
    expect((await admin.delete(`/api/users/archive/${ct.id}`).send({ confirm: 'DELETE' })).status).toBe(200);
    const convo = (await admin.get(`/api/messages/conversation?threadId=${thread}`)).body;
    expect(convo.messages.some((m) => m.sender_name === 'Deleted user')).toBe(true);
    expect(convo.messages.some((m) => m.sender_id === ids.grace)).toBe(true);
  });
});
