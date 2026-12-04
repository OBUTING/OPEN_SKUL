// Staff messaging. Who may write to whom, which broadcast channels a person belongs to, and the queries behind the
// Messages screen. Everything here works with a `db` (anything with .query) so it can run inside a transaction.
const AppError = require('../utils/AppError');

const ADMIN_ROLES = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
const TEACHER_ROLES = ['teacher', 'senior_teacher'];
const MESSAGING_ROLES = [...ADMIN_ROLES, ...TEACHER_ROLES];
const MAX_BODY = 4000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// an id that is not even a UUID is "not found", never a database error
const needUuid = (id, what) => {
  if (!UUID.test(String(id || ''))) throw new AppError(`${what} not found.`, 404, 'NOT_FOUND');
  return String(id);
};

const GROUPS = {
  class_teachers: { title: 'All class teachers', description: 'Everyone who is the class teacher of a class' },
  all_teachers: { title: 'All teachers', description: 'Every teacher, class teachers and subject teachers' },
};

const isAdmin = (role) => ADMIN_ROLES.includes(role);
const isTeacher = (role) => TEACHER_ROLES.includes(role);

// A message is plain text: tidy the line endings, drop control characters, and refuse empty or very long ones.
function cleanBody(raw) {
  const body = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (!body) throw new AppError('Write a message first.', 422, 'VALIDATION_ERROR');
  if (body.length > MAX_BODY) throw new AppError(`That message is too long (${MAX_BODY} characters at most).`, 422, 'VALIDATION_ERROR');
  return body;
}

async function getPerson(db, id) {
  const { rows } = await db.query(
    `SELECT u.id, u.full_name, u.is_active, u.deleted_at, r.name AS role
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [id]);
  return rows[0] || null;
}

// Is `a` the class teacher of a class in which `b` teaches a subject?
async function isClassTeacherOfTeachersClass(db, a, b) {
  const { rows } = await db.query(
    `SELECT 1 FROM classes c JOIN teacher_subjects ts ON ts.class_id = c.id
     WHERE c.class_teacher_id = $1 AND ts.teacher_id = $2 LIMIT 1`, [a, b]);
  return rows.length > 0;
}

/**
 * The rules for who may write to whom:
 *   - administrators (head teacher, deputy, super admin) and teachers can write to each other, both ways
 *   - the senior teacher, who assigns subject teachers, can write to every teacher, and every teacher to them
 *   - a class teacher and the subject teachers of their class can write to each other
 *   - two teachers with no such link cannot
 * Only active, not-deleted staff can be written to.
 */
async function canMessage(db, sender, recipient) {
  if (!sender || !recipient || sender.id === recipient.id) return false;
  if (!recipient.is_active || recipient.deleted_at) return false;
  const sOk = isAdmin(sender.role) || isTeacher(sender.role);
  const rOk = isAdmin(recipient.role) || isTeacher(recipient.role);
  if (!sOk || !rOk) return false;
  if (isAdmin(sender.role) || isAdmin(recipient.role)) return true;
  if (sender.role === 'senior_teacher' || recipient.role === 'senior_teacher') return true;
  return (await isClassTeacherOfTeachersClass(db, sender.id, recipient.id)) || (await isClassTeacherOfTeachersClass(db, recipient.id, sender.id));
}

// Is this person in a broadcast channel? (Membership is read from roles and class assignments every time.)
async function isGroupMember(db, userId, key) {
  const { rows } = await db.query(
    `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1 AND u.is_active AND u.deleted_at IS NULL AND (
       r.name = ANY($2)
       OR ($3 = 'all_teachers' AND r.name = ANY($4))
       OR ($3 = 'class_teachers' AND EXISTS (SELECT 1 FROM classes c WHERE c.class_teacher_id = u.id))
     )`, [userId, ADMIN_ROLES, key, TEACHER_ROLES]);
  return rows.length > 0;
}

async function groupMemberCount(db, key) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.is_active AND u.deleted_at IS NULL AND r.name <> ALL($1) AND (
       ($2 = 'all_teachers' AND r.name = ANY($3))
       OR ($2 = 'class_teachers' AND EXISTS (SELECT 1 FROM classes c WHERE c.class_teacher_id = u.id)))`,
    [ADMIN_ROLES, key, TEACHER_ROLES]);
  return rows[0].n;
}

async function myGroupKeys(db, userId) {
  const keys = [];
  for (const k of Object.keys(GROUPS)) if (await isGroupMember(db, userId, k)) keys.push(k);
  return keys;
}

// ---- threads ------------------------------------------------------------------------------------
const orderedPair = (a, b) => (String(a).toLowerCase() < String(b).toLowerCase() ? [a, b] : [b, a]);

async function ensureDirectThread(db, a, b) {
  const [x, y] = orderedPair(a, b);
  await db.query(
    `INSERT INTO message_threads (kind, user_a, user_b) VALUES ('direct', $1, $2) ON CONFLICT (user_a, user_b) WHERE kind = 'direct' DO NOTHING`, [x, y]);
  return (await db.query(`SELECT id FROM message_threads WHERE kind = 'direct' AND user_a = $1 AND user_b = $2`, [x, y])).rows[0].id;
}
async function findDirectThread(db, a, b) {
  const [x, y] = orderedPair(a, b);
  const { rows } = await db.query(`SELECT id FROM message_threads WHERE kind = 'direct' AND user_a = $1 AND user_b = $2`, [x, y]);
  return rows[0] ? rows[0].id : null;
}
async function groupThreadId(db, key) {
  const { rows } = await db.query(`SELECT id FROM message_threads WHERE kind = 'group' AND group_key = $1`, [key]);
  if (!rows[0]) throw new AppError('That channel does not exist.', 404, 'NOT_FOUND');
  return rows[0].id;
}

async function insertMessage(db, threadId, senderId, body) {
  const { rows } = await db.query(
    `INSERT INTO messages (thread_id, sender_id, body) VALUES ($1, $2, $3) RETURNING id, thread_id, sender_id, body, created_at`, [threadId, senderId, body]);
  // writing counts as having read everything up to now
  await db.query(
    `INSERT INTO message_reads (thread_id, user_id, last_read_at) VALUES ($1, $2, now())
     ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at = now()`, [threadId, senderId]);
  return rows[0];
}

async function sendDirect(db, sender, recipientId, rawBody) {
  const body = cleanBody(rawBody);
  const recipient = await getPerson(db, needUuid(recipientId, 'That person'));
  if (!recipient) throw new AppError('That person was not found.', 404, 'NOT_FOUND');
  if (recipient.id === sender.id) throw new AppError('You cannot message yourself.', 400, 'CANNOT_MESSAGE_SELF');
  if (!(await canMessage(db, sender, recipient))) {
    throw new AppError('You cannot message this person from here.', 403, 'FORBIDDEN');
  }
  const threadId = await ensureDirectThread(db, sender.id, recipient.id);
  return { message: await insertMessage(db, threadId, sender.id, body), threadId };
}

async function postToGroup(db, sender, key, rawBody) {
  if (!GROUPS[key]) throw new AppError('That channel does not exist.', 404, 'NOT_FOUND');
  if (!isAdmin(sender.role)) throw new AppError('Only the school administration can post to a whole group. You can reply to them privately.', 403, 'FORBIDDEN');
  const body = cleanBody(rawBody);
  const threadId = await groupThreadId(db, key);
  return { message: await insertMessage(db, threadId, sender.id, body), threadId, recipients: await groupMemberCount(db, key) };
}

async function getThread(db, threadId) {
  const { rows } = await db.query('SELECT id, kind, group_key, user_a, user_b FROM message_threads WHERE id = $1', [threadId]);
  return rows[0] || null;
}

// A person can open a thread only if they are in it (a direct thread) or in the channel (a group thread).
async function assertThreadAccess(db, me, thread) {
  if (!thread) throw new AppError('Conversation not found.', 404, 'NOT_FOUND');
  const ok = thread.kind === 'direct' ? (thread.user_a === me.id || thread.user_b === me.id) : await isGroupMember(db, me.id, thread.group_key);
  if (!ok) throw new AppError('You do not have access to this conversation.', 403, 'FORBIDDEN');
}

/**
 * One conversation, oldest message first. Pass `before` (an ISO time) for older messages, or `after` for new
 * ones. For a person with no thread yet, `threadId` is null and the list is empty.
 */
async function loadConversation(db, me, { threadId = null, userId = null, groupKey = null, before = null, after = null, limit = 50 }) {
  let thread = null, other = null;
  if (threadId) {
    thread = await getThread(db, needUuid(threadId, 'Conversation'));
    if (!thread) throw new AppError('Conversation not found.', 404, 'NOT_FOUND');
  } else if (groupKey) {
    if (!GROUPS[groupKey]) throw new AppError('That channel does not exist.', 404, 'NOT_FOUND');
    thread = await getThread(db, await groupThreadId(db, groupKey));
  } else if (userId) {
    other = await getPerson(db, needUuid(userId, 'That person'));
    if (!other) throw new AppError('That person was not found.', 404, 'NOT_FOUND');
    const id = await findDirectThread(db, me.id, other.id);
    thread = id ? await getThread(db, id) : null;
    if (!thread && !(await canMessage(db, me, other))) throw new AppError('You cannot message this person from here.', 403, 'FORBIDDEN');
  }
  if (!thread && !other && !groupKey) throw new AppError('Say which conversation: a thread, a person or a group.', 422, 'VALIDATION_ERROR');
  if (thread) await assertThreadAccess(db, me, thread);
  if (thread && thread.kind === 'direct' && !other) other = await getPerson(db, thread.user_a === me.id ? thread.user_b : thread.user_a);

  const max = Math.min(Math.max(Number(limit) || 50, 1), 100);
  let messages = [], hasMore = false;
  if (thread) {
    const params = [thread.id];
    let cond = '';
    if (before) { params.push(before); cond = `AND m.created_at < $${params.length}`; }
    if (after) { params.push(after); cond = `AND m.created_at > $${params.length}`; }
    const { rows } = await db.query(
      `SELECT m.id, m.sender_id, u.full_name AS sender_name, m.body, m.created_at
       FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE m.thread_id = $1 ${cond} ORDER BY m.created_at ${after ? 'ASC' : 'DESC'} LIMIT ${max + 1}`, params);
    hasMore = !after && rows.length > max;
    messages = (after ? rows : rows.slice(0, max).reverse()).slice(0, max);
  }

  const isGroup = thread ? thread.kind === 'group' : !!groupKey;
  const key = groupKey || (thread && thread.group_key);
  const canReply = isGroup ? isAdmin(me.role) : !!other && (await canMessage(db, me, other));
  return {
    threadId: thread ? thread.id : null,
    kind: isGroup ? 'group' : 'direct',
    title: isGroup ? GROUPS[key].title : other.full_name,
    description: isGroup ? GROUPS[key].description : null,
    groupKey: isGroup ? key : null,
    other: other ? { id: other.id, name: other.full_name, role: other.role } : null,
    canReply, messages, hasMore, myId: me.id,
  };
}

async function markRead(db, me, threadId) {
  await assertThreadAccess(db, me, await getThread(db, needUuid(threadId, 'Conversation')));
  await db.query(
    `INSERT INTO message_reads (thread_id, user_id, last_read_at) VALUES ($1, $2, now())
     ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at = now()`, [threadId, me.id]);
}

// For each of my conversations: the other person (or channel), the latest message, and how many are unread.
async function threadStats(db, meId, groupKeys) {
  const { rows } = await db.query(
    `SELECT t.id AS thread_id, t.kind, t.group_key,
            CASE WHEN t.kind = 'direct' THEN (CASE WHEN t.user_a = $1 THEN t.user_b ELSE t.user_a END) END AS other_id,
            lm.body AS last_body, lm.created_at AS last_at, lm.sender_id AS last_sender,
            (SELECT COUNT(*)::int FROM messages m WHERE m.thread_id = t.id AND m.sender_id <> $1
               AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)) AS unread
     FROM message_threads t
     LEFT JOIN message_reads r ON r.thread_id = t.id AND r.user_id = $1
     LEFT JOIN LATERAL (SELECT body, created_at, sender_id FROM messages WHERE thread_id = t.id ORDER BY created_at DESC LIMIT 1) lm ON true
     WHERE (t.kind = 'direct' AND (t.user_a = $1 OR t.user_b = $1)) OR (t.kind = 'group' AND t.group_key = ANY($2))`,
    [meId, groupKeys]);
  return rows;
}

async function unreadTotal(db, meId) {
  const keys = await myGroupKeys(db, meId);
  return (await threadStats(db, meId, keys)).reduce((n, r) => n + r.unread, 0);
}

const preview = (s) => (s.length > 70 ? `${s.slice(0, 70).trimEnd()}…` : s).replace(/\s+/g, ' ');

/**
 * The people a person can write to, arranged the way they would look for them:
 *   administration  - sees class teachers and teachers separately, plus the two broadcast channels
 *   a teacher       - sees the administration, their own class's teachers (if a class teacher) and the class
 *                     teachers of the classes they teach in (if a subject teacher)
 */
async function buildContacts(db, me) {
  const keys = await myGroupKeys(db, me.id);
  const stats = await threadStats(db, me.id, keys);
  const byOther = new Map(stats.filter((s) => s.kind === 'direct').map((s) => [s.other_id, s]));
  const byGroup = new Map(stats.filter((s) => s.kind === 'group').map((s) => [s.group_key, s]));
  const asStats = (s) => (s ? { threadId: s.thread_id, unread: s.unread, last: s.last_body ? { text: preview(s.last_body), at: s.last_at, mine: s.last_sender === me.id } : null } : { threadId: null, unread: 0, last: null });

  const staff = (await db.query(
    `SELECT u.id, u.full_name, r.name AS role,
            COALESCE((SELECT json_agg(c.name ORDER BY c.name) FROM classes c WHERE c.class_teacher_id = u.id), '[]'::json) AS class_teacher_of,
            COALESCE((SELECT json_agg(DISTINCT sub.name ORDER BY sub.name) FROM teacher_subjects ts JOIN subjects sub ON sub.id = ts.subject_id WHERE ts.teacher_id = u.id), '[]'::json) AS subjects,
            COALESCE((SELECT json_agg(DISTINCT c.name ORDER BY c.name) FROM teacher_subjects ts JOIN classes c ON c.id = ts.class_id WHERE ts.teacher_id = u.id), '[]'::json) AS teaches_in
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.is_active AND u.deleted_at IS NULL AND u.id <> $1 AND r.name = ANY($2) ORDER BY u.full_name`,
    [me.id, MESSAGING_ROLES])).rows;

  const item = (p, detail) => ({ kind: 'user', id: p.id, name: p.full_name, role: p.role, detail, ...asStats(byOther.get(p.id)) });
  const sections = [];

  const groups = keys.map((k) => ({
    kind: 'group', key: k, title: GROUPS[k].title, detail: GROUPS[k].description, canPost: isAdmin(me.role), ...asStats(byGroup.get(k)),
  }));
  for (const g of groups) g.members = null;
  if (isAdmin(me.role)) for (const g of groups) g.members = await groupMemberCount(db, g.key);
  if (groups.length) sections.push({ key: 'groups', title: 'Broadcast to everyone at once', note: isAdmin(me.role) ? null : 'Only the administration posts here. Reply to them privately below.', items: groups });

  const admins = staff.filter((p) => isAdmin(p.role));
  const teachers = staff.filter((p) => isTeacher(p.role));
  const classTeachers = teachers.filter((p) => p.class_teacher_of.length);
  const subjectTeachers = teachers.filter((p) => p.subjects.length);
  const neither = teachers.filter((p) => !p.class_teacher_of.length && !p.subjects.length);

  if (isAdmin(me.role) || me.role === 'senior_teacher') {
    if (!isAdmin(me.role) && admins.length) sections.push({ key: 'administration', title: 'Administration', items: admins.map((p) => item(p, 'Administration')) });
    sections.push({ key: 'classTeachers', title: 'Class teachers', empty: 'No class teachers yet. The head teacher chooses them under Classes & Fees.',
      items: classTeachers.map((p) => item(p, `Class teacher · ${p.class_teacher_of.join(', ')}`)) });
    sections.push({ key: 'teachers', title: 'Teachers (subject teachers)', empty: 'No subject teachers yet. The senior teacher assigns them.',
      items: subjectTeachers.map((p) => item(p, `${p.subjects.slice(0, 3).join(', ')}${p.subjects.length > 3 ? '…' : ''} · ${p.teaches_in.join(', ')}`)) });
    if (neither.length) sections.push({ key: 'otherStaff', title: 'Teachers without a class or subject yet', items: neither.map((p) => item(p, 'Not assigned yet')) });
    if (isAdmin(me.role) && admins.length) sections.push({ key: 'administration', title: 'Other administrators', items: admins.map((p) => item(p, 'Administration')) });
  } else {
    sections.push({ key: 'administration', title: 'Administration', items: admins.map((p) => item(p, 'Administration')) });
    const seniors = teachers.filter((p) => p.role === 'senior_teacher');
    if (seniors.length) sections.push({ key: 'senior', title: 'Senior teacher', items: seniors.map((p) => item(p, 'Senior teacher')) });
    // my class's teachers: those who teach a subject in a class where I am the class teacher
    const mine = (await db.query(
      `SELECT DISTINCT ts.teacher_id, c.name AS class_name, sub.name AS subject
       FROM classes c JOIN teacher_subjects ts ON ts.class_id = c.id JOIN subjects sub ON sub.id = ts.subject_id
       WHERE c.class_teacher_id = $1 AND ts.teacher_id <> $1`, [me.id])).rows;
    if (mine.length || (await db.query('SELECT 1 FROM classes WHERE class_teacher_id = $1', [me.id])).rows.length) {
      const ids = [...new Set(mine.map((r) => r.teacher_id))];
      sections.push({ key: 'myTeachers', title: 'Teachers in my class', empty: 'No subject teachers have been assigned to your class yet.',
        items: teachers.filter((p) => ids.includes(p.id) && p.role !== 'senior_teacher').map((p) => item(p, mine.filter((r) => r.teacher_id === p.id).map((r) => `${r.subject} · ${r.class_name}`).slice(0, 3).join(', '))) });
    }
    // the class teachers of the classes I teach in
    const teachIn = (await db.query(
      `SELECT DISTINCT c.class_teacher_id AS id, c.name AS class_name FROM teacher_subjects ts JOIN classes c ON c.id = ts.class_id
       WHERE ts.teacher_id = $1 AND c.class_teacher_id IS NOT NULL AND c.class_teacher_id <> $1`, [me.id])).rows;
    if (teachIn.length) {
      const ids = [...new Set(teachIn.map((r) => r.id))];
      sections.push({ key: 'myClassTeachers', title: 'Class teachers of classes I teach in', items: teachers.filter((p) => ids.includes(p.id) && p.role !== 'senior_teacher')
        .map((p) => item(p, `Class teacher · ${teachIn.filter((r) => r.id === p.id).map((r) => r.class_name).join(', ')}`)) });
    }
  }
  return { sections, unreadTotal: stats.reduce((n, r) => n + r.unread, 0) };
}

module.exports = {
  ADMIN_ROLES, TEACHER_ROLES, MESSAGING_ROLES, GROUPS, MAX_BODY, cleanBody, canMessage, isGroupMember, groupMemberCount,
  sendDirect, postToGroup, loadConversation, markRead, unreadTotal, buildContacts, getPerson,
};
