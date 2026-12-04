// Bulk import of learners and their parents/guardians from a spreadsheet (CSV, or rows pasted
// from Excel / Google Sheets). Used by both the admin "Import Learners" screen and the
// `npm run import:students` command, so they always behave the same way.
//
//   parseTable(text)            -> { headers, rows }            read the text, whatever the delimiter
//   planImport(db, text)        -> plan                         validate everything, change nothing
//   commitImport(plan, opts)    -> result                       save the valid rows, all-or-nothing
//
// Design rules:
//  * Nothing is written until the plan is committed, and the commit is ONE transaction — a failure
//    half-way leaves the database exactly as it was.
//  * Re-importing the same file is safe: learners already registered (same admission number AND
//    birth certificate entry number) are reported as "already registered" and left alone.
//  * One parent account per email address. Siblings (and a parent who appears on many rows) share
//    it; each child gets its own parent↔child link with its own relationship.
//  * Parents who are new get a one-time temporary password (returned once, never stored in clear)
//    and must change it at first login — same as registering a parent by hand.
const { withTransaction } = require('../config/db');
const { hashPassword, generateTempPassword } = require('../utils/password');
const { RELATIONSHIPS } = require('../validators/schemas');

const MAX_ROWS = 2000;

// ---------------------------------------------------------------- reading the table ----------

// Splits text into records the way a spreadsheet would: quoted cells may contain the delimiter,
// quotes and line breaks. `delimiter` is auto-detected from the header line.
function splitRecords(text, delimiter) {
  const records = [];
  let row = [], cell = '', inQuotes = false, line = 1, startLine = 1;
  const pushCell = () => { row.push(cell); cell = ''; };
  const pushRow = () => {
    pushCell();
    if (row.some(c => c.trim() !== '')) records.push({ line: startLine, cells: row });
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false; }
      else { if (ch === '\n') line++; cell += ch; }
    } else if (ch === '"' && cell === '') inQuotes = true;
    else if (ch === delimiter) pushCell();
    else if (ch === '\r') { /* the \n that follows ends the line */ }
    else if (ch === '\n') { pushRow(); line++; startLine = line; }
    else cell += ch;
  }
  if (cell !== '' || row.length) pushRow();
  return records;
}

function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/).find(l => l.trim() !== '') || '';
  let best = ',', bestCount = -1;
  for (const d of ['\t', ',', ';']) {
    const n = firstLine.split(d).length - 1;
    if (n > bestCount) { best = d; bestCount = n; }
  }
  return best;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Column headings we recognise (compared with spaces, punctuation and capitals ignored).
const HEADERS = {
  fullName: ['pupilfullname', 'fullname', 'learnername', 'learnerfullname', 'pupilname', 'studentname', 'studentfullname', 'name', 'learner', 'pupil', 'student'],
  gender: ['gender', 'sex'],
  className: ['grade', 'class', 'classname', 'gradeclass', 'gradeandstream', 'gradestream'],
  admissionNumber: ['admissionnumber', 'admissionno', 'admno', 'admission', 'admnumber'],
  birthCertificateNo: ['birthcertificatenumber', 'birthcertificateno', 'birthcertificateentryno', 'birthcertificateentrynumber', 'birthcertno', 'birthcertificate', 'entryno', 'entrynumber', 'birthcert'],
  dateOfBirth: ['dateofbirth', 'dob', 'birthdate', 'dateofbirthddmmyyyy'],
  parentName: ['parentguardianname', 'parentname', 'guardianname', 'parentguardian', 'parent', 'guardian', 'parentfullname'],
  parentEmail: ['parentemail', 'guardianemail', 'parentguardianemail', 'email', 'emailaddress'],
  parentIdNumber: ['parentidnumber', 'parentidno', 'parentid', 'guardianidnumber', 'guardianid', 'idnumber', 'nationalid', 'parentnationalid'],
  parentPhone: ['parentphonenumber', 'parentphone', 'guardianphone', 'guardianphonenumber', 'parentcontact', 'guardiancontact', 'phonenumber', 'phone', 'contact'],
  relationship: ['relationshiptopupil', 'relationshiptolearner', 'relationshiptochild', 'relationship', 'relation'],
};
const REQUIRED = ['fullName', 'className', 'admissionNumber', 'birthCertificateNo'];
const FIELD_LABEL = {
  fullName: 'Pupil Full Name', className: 'Grade (class)', admissionNumber: 'Admission Number',
  birthCertificateNo: 'Birth Certificate Number', parentName: 'Parent/Guardian Name', parentEmail: 'Parent Email', parentPhone: 'Parent Phone Number',
};

function parseTable(text) {
  const clean = String(text || '').replace(/^﻿/, '');
  if (!clean.trim()) return { headers: [], rows: [], missing: [], error: 'There is nothing to import — the file or pasted text is empty.' };
  const delimiter = detectDelimiter(clean);
  const records = splitRecords(clean, delimiter);
  if (records.length < 2) return { headers: [], rows: [], missing: [], error: 'Only a heading row was found — there are no learners below it.' };

  const headerCells = records[0].cells.map(c => c.trim());
  const columnOf = {};
  headerCells.forEach((h, idx) => {
    const n = norm(h);
    for (const [field, names] of Object.entries(HEADERS)) {
      if (columnOf[field] === undefined && names.includes(n)) { columnOf[field] = idx; break; }
    }
  });
  const missing = REQUIRED.filter(f => columnOf[f] === undefined);
  if (missing.length) {
    return { headers: headerCells, rows: [], missing, error:
      `The heading row is missing: ${missing.map(f => FIELD_LABEL[f]).join(', ')}. Headings found: ${headerCells.filter(Boolean).join(', ') || '(none)'}.` };
  }
  if (records.length - 1 > MAX_ROWS) {
    return { headers: headerCells, rows: [], missing: [], error: `That is more than ${MAX_ROWS} learners in one go. Split the file into smaller parts.` };
  }

  const rows = records.slice(1).map(rec => {
    const raw = {};
    for (const [field, idx] of Object.entries(columnOf)) raw[field] = (rec.cells[idx] ?? '').trim();
    return { line: rec.line, raw };
  });
  return { headers: headerCells, rows, missing: [], error: null };
}

// ---------------------------------------------------------------- cleaning each value --------

function titleCase(s) { return s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase()); }

// "grade 4  blue" -> { name: "Grade 4 Blue", gradeLevel: "Grade 4" }. null if it can't be read.
function parseClassName(input) {
  const s = String(input || '').trim().replace(/\s+/g, ' ');
  if (!s) return null;
  let m = /^(?:grade|gr\.?|g)\s*(\d{1,2})\b\s*(.*)$/i.exec(s);
  if (m) {
    const stream = m[2] ? titleCase(m[2]) : '';
    return { name: `Grade ${Number(m[1])}${stream ? ' ' + stream : ''}`, gradeLevel: `Grade ${Number(m[1])}` };
  }
  m = /^pp\s*(\d)\b\s*(.*)$/i.exec(s);
  if (m) {
    const stream = m[2] ? titleCase(m[2]) : '';
    return { name: `PP${m[1]}${stream ? ' ' + stream : ''}`, gradeLevel: `PP${m[1]}` };
  }
  return null;
}

function parseDate(input) {
  const s = String(input || '').trim();
  if (!s) return { value: null };
  let y, mo, d, m;
  if ((m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else return { error: `date of birth "${s}" is not in day/month/year form (e.g. 30/01/2015)` };
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return { error: `date of birth "${s}" is not a real date` };
  const today = new Date();
  if (dt > today) return { error: `date of birth "${s}" is in the future` };
  if (today.getUTCFullYear() - y > 25) return { error: `date of birth "${s}" would make the learner over 25 — check the year` };
  return { value: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
}

// Kenyan mobile numbers, however they were typed: 0712 345 678, +254712345678, 254712345678, or
// 712345678 (Excel drops the leading zero). Stored as 0712345678.
function parsePhone(input) {
  let s = String(input || '').replace(/[\s\-().]/g, '');
  if (!s) return { value: null };
  if (s.startsWith('+')) s = s.slice(1);
  if (/^254[17]\d{8}$/.test(s)) s = '0' + s.slice(3);
  else if (/^[17]\d{8}$/.test(s)) s = '0' + s;
  if (!/^0[17]\d{8}$/.test(s)) return { error: `phone number "${input}" does not look like a Kenyan mobile number (e.g. 0712345678)` };
  return { value: s };
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function parseGender(input) {
  const s = String(input || '').trim().toLowerCase();
  if (!s) return { value: null };
  if (['male', 'm', 'boy'].includes(s)) return { value: 'male' };
  if (['female', 'f', 'girl'].includes(s)) return { value: 'female' };
  return { error: `gender "${input}" should be Male or Female` };
}

const RELATION_ALIASES = { brother: 'sibling', sister: 'sibling', stepmother: 'guardian', stepfather: 'guardian', mum: 'mother', mom: 'mother', dad: 'father',
  grandma: 'grandmother', grandpa: 'grandfather', auntie: 'aunt', aunty: 'aunt' };
function parseRelationship(input) {
  const s = String(input || '').trim().toLowerCase();
  if (!s) return { value: 'guardian' };
  const v = RELATION_ALIASES[s] || s;
  if (RELATIONSHIPS.includes(v)) return { value: v };
  return { value: 'other', warning: `relationship "${input}" was saved as "other"` };
}

// ---------------------------------------------------------------- planning -------------------

// Reads, cleans and checks every row against the file itself and the database. Changes nothing.
// `db` is anything with .query(sql, params) — the pool, or a transaction client.
async function planImport(db, text, { createMissingClasses = false } = {}) {
  const table = parseTable(text);
  if (table.error) return { fatal: table.error, headers: table.headers };

  const rows = table.rows.map(({ line, raw }) => ({ line, raw, problems: [], warnings: [], clean: {} }));

  // ---- 1. clean each row on its own
  for (const r of rows) {
    const { raw, clean, problems, warnings } = r;
    const need = (cond, msg) => { if (!cond) problems.push(msg); };

    clean.fullName = raw.fullName.replace(/\s+/g, ' ').trim();
    need(clean.fullName.length >= 2 && clean.fullName.length <= 150, 'learner name is missing');
    clean.admissionNumber = raw.admissionNumber.trim();
    need(clean.admissionNumber && clean.admissionNumber.length <= 30, 'admission number is missing or longer than 30 characters');
    clean.birthCertificateNo = raw.birthCertificateNo.trim();
    need(clean.birthCertificateNo && clean.birthCertificateNo.length <= 30, 'birth certificate number is missing or longer than 30 characters');

    const cls = parseClassName(raw.className);
    if (cls) clean.cls = cls; else problems.push(`grade/class "${raw.className}" could not be read (use e.g. "Grade 4 Blue")`);

    const g = parseGender(raw.gender); if (g.error) problems.push(g.error); else clean.gender = g.value;
    const d = parseDate(raw.dateOfBirth); if (d.error) problems.push(d.error); else clean.dateOfBirth = d.value;

    // Parent block: all-blank is allowed (register the learner now, add the parent later);
    // otherwise name, email and phone are all needed so the parent can actually log in.
    const hasParent = [raw.parentName, raw.parentEmail, raw.parentPhone, raw.parentIdNumber].some(v => v && v.trim());
    if (hasParent) {
      clean.parent = {};
      clean.parent.fullName = (raw.parentName || '').replace(/\s+/g, ' ').trim();
      need(clean.parent.fullName.length >= 2 && clean.parent.fullName.length <= 150, 'parent/guardian name is missing');
      clean.parent.email = (raw.parentEmail || '').trim().toLowerCase();
      need(clean.parent.email && EMAIL_RE.test(clean.parent.email) && clean.parent.email.length <= 180, `parent email "${raw.parentEmail || ''}" is missing or not valid`);
      const ph = parsePhone(raw.parentPhone);
      if (ph.error) problems.push(ph.error); else if (!ph.value) problems.push('parent phone number is missing'); else clean.parent.phone = ph.value;
      const idn = (raw.parentIdNumber || '').trim();
      if (idn && !/^[A-Za-z0-9]{5,20}$/.test(idn)) problems.push(`parent ID number "${idn}" should be 5–20 letters/digits`); else clean.parent.idNumber = idn || null;
      const rel = parseRelationship(raw.relationship);
      clean.parent.relationship = rel.value;
      if (rel.warning) warnings.push(rel.warning);
    }
  }

  // ---- 2. duplicates inside the file itself
  const seenAdm = new Map(), seenCert = new Map();
  for (const r of rows) {
    if (r.clean.admissionNumber) {
      const k = r.clean.admissionNumber.toLowerCase();
      if (seenAdm.has(k)) r.problems.push(`admission number ${r.clean.admissionNumber} is already used on row ${seenAdm.get(k)} of this file`); else seenAdm.set(k, r.line);
    }
    if (r.clean.birthCertificateNo) {
      const k = r.clean.birthCertificateNo.toLowerCase();
      if (seenCert.has(k)) r.problems.push(`birth certificate number ${r.clean.birthCertificateNo} is already used on row ${seenCert.get(k)} of this file`); else seenCert.set(k, r.line);
    }
  }

  // ---- 3. the same parent on several rows must be the same person
  const firstParentRow = new Map();
  for (const r of rows) {
    const p = r.clean.parent; if (!p || !p.email) continue;
    const first = firstParentRow.get(p.email);
    if (!first) { firstParentRow.set(p.email, { line: r.line, p }); continue; }
    const diffs = [];
    if (norm(first.p.fullName) !== norm(p.fullName)) diffs.push('name');
    if (first.p.phone && p.phone && first.p.phone !== p.phone) diffs.push('phone');
    if (first.p.idNumber && p.idNumber && first.p.idNumber !== p.idNumber) diffs.push('ID number');
    if (diffs.length) r.warnings.push(`this parent email also appears on row ${first.line} with a different ${diffs.join(' and ')} — the details from row ${first.line} are kept`);
  }

  // ---- 4. check against what is already in the database
  const yearRow = (await db.query('SELECT id, name FROM academic_years WHERE is_current = true ORDER BY id DESC LIMIT 1')).rows[0];
  const classRows = yearRow ? (await db.query('SELECT id, name, class_teacher_id FROM classes WHERE academic_year_id = $1', [yearRow.id])).rows : [];
  const classByName = new Map(classRows.map(c => [c.name.toLowerCase().replace(/\s+/g, ' '), c]));

  const adms = [...new Set(rows.map(r => r.clean.admissionNumber).filter(Boolean))];
  const certs = [...new Set(rows.map(r => r.clean.birthCertificateNo).filter(Boolean))];
  const existingStudents = (await db.query(
    `SELECT id, admission_number, birth_certificate_no, full_name FROM students
     WHERE admission_number = ANY($1::text[]) OR birth_certificate_no = ANY($2::text[])`, [adms, certs])).rows;
  const stByAdm = new Map(existingStudents.map(s => [s.admission_number.toLowerCase(), s]));
  const stByCert = new Map(existingStudents.filter(s => s.birth_certificate_no).map(s => [s.birth_certificate_no.toLowerCase(), s]));

  const emails = [...new Set(rows.map(r => r.clean.parent && r.clean.parent.email).filter(Boolean))];
  const existingUsers = emails.length ? (await db.query(
    `SELECT u.id, u.email, u.full_name, u.deleted_at, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE lower(u.email) = ANY($1::text[])`, [emails])).rows : [];
  const userByEmail = new Map(existingUsers.map(u => [u.email.toLowerCase(), u]));

  const classesToCreate = new Map();   // lower name -> {name, gradeLevel}
  for (const r of rows) {
    r.status = 'new';
    if (r.problems.length) { r.status = 'error'; continue; }
    const c = r.clean;

    const byAdm = stByAdm.get(c.admissionNumber.toLowerCase());
    const byCert = stByCert.get(c.birthCertificateNo.toLowerCase());
    if (byAdm && byCert && byAdm.id === byCert.id) { r.status = 'exists'; r.existing = byAdm; continue; }
    if (byAdm) r.problems.push(`admission number ${c.admissionNumber} already belongs to a different learner (${byAdm.full_name})`);
    if (byCert) r.problems.push(`birth certificate number ${c.birthCertificateNo} already belongs to ${byCert.full_name} (${byCert.admission_number})`);

    if (c.parent) {
      const u = userByEmail.get(c.parent.email);
      if (u && u.deleted_at) r.problems.push(`email ${c.parent.email} belongs to a deleted account (restore it from Deleted Users, or use another email)`);
      else if (u && u.role !== 'parent') r.problems.push(`email ${c.parent.email} already belongs to a ${u.role.replace(/_/g, ' ')} account, not a parent`);
      else if (u) r.existingParent = u;
    }

    const key = c.cls && c.cls.name.toLowerCase();
    if (key && !r.problems.length) {
      const found = classByName.get(key);
      if (found) c.classId = found.id;
      else if (!yearRow) r.problems.push('there is no current academic year, so classes cannot be created — set one under Classes & Fees first');
      else if (createMissingClasses) classesToCreate.set(key, c.cls);
      else { r.problems.push(`class "${c.cls.name}" does not exist yet`); r.missingClass = c.cls; }
    }
    if (r.problems.length) r.status = 'error';
  }
  // classes that are needed but weren't allowed to be created (the screen offers a tick-box for these)
  const missingClasses = new Map();
  for (const r of rows) if (r.missingClass) missingClasses.set(r.missingClass.name.toLowerCase(), r.missingClass);

  // ---- 5. summary
  const ok = rows.filter(r => r.status === 'new');
  const perClass = new Map();
  for (const r of ok) { const k = r.clean.cls.name; perClass.set(k, (perClass.get(k) || 0) + 1); }
  const newEmails = new Set(), linkedExisting = new Set();
  for (const r of ok) {
    const p = r.clean.parent; if (!p) continue;
    if (r.existingParent) linkedExisting.add(p.email); else newEmails.add(p.email);
  }
  const summary = {
    rows: rows.length,
    newLearners: ok.length,
    alreadyRegistered: rows.filter(r => r.status === 'exists').length,
    needFixing: rows.filter(r => r.status === 'error').length,
    newParents: newEmails.size,
    existingParentsLinked: linkedExisting.size,
    learnersWithoutParent: ok.filter(r => !r.clean.parent).length,
    classesToCreate: [...classesToCreate.values()].map(c => c.name).sort(),
    classesMissing: [...missingClasses.values()].map(c => c.name).sort(),
    perClass: [...perClass.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([name, count]) => ({
      name, count, isNew: !classByName.has(name.toLowerCase()) })),
    academicYear: yearRow ? yearRow.name : null,
  };
  const problems = rows.filter(r => r.status === 'error').map(r => ({
    row: r.line, learner: r.clean.fullName || r.raw.fullName, admissionNumber: r.clean.admissionNumber || r.raw.admissionNumber, problems: r.problems }));
  const warnings = rows.filter(r => r.warnings.length && r.status !== 'error').map(r => ({
    row: r.line, learner: r.clean.fullName, warnings: r.warnings }));

  return { fatal: null, rows, yearRow, summary, problems, warnings, classesToCreate: [...classesToCreate.values()] };
}

// ---------------------------------------------------------------- committing -----------------

// Saves every valid row of a plan in one transaction. Returns what happened, including the
// one-time parent login sheet (new parents only).
async function commitImport(plan) {
  const ok = plan.rows.filter(r => r.status === 'new');
  if (!ok.length) return { saved: 0, newParents: 0, credentials: [], createdClasses: [] };

  // New parent accounts: one per email, details from the first row that mentions them. Hashed
  // BEFORE the transaction starts so the database isn't held open while bcrypt works.
  const newParents = new Map();
  for (const r of ok) {
    const p = r.clean.parent;
    if (p && !r.existingParent && !newParents.has(p.email)) newParents.set(p.email, { ...p, tempPassword: generateTempPassword() });
  }
  // Cost 8 (not the usual 12): these are 10 random characters (~57 bits), valid until the parent's
  // first sign-in, and hundreds are hashed in one request — at cost 12 a school-sized import would
  // run for over a minute on a small host and risk timing out.
  for (const p of newParents.values()) p.hash = await hashPassword(p.tempPassword, 8);

  return withTransaction(async (client) => {
    // 1. classes that don't exist yet
    const classId = new Map();
    const createdClasses = [];
    for (const c of plan.classesToCreate) {
      const { rows } = await client.query(
        `INSERT INTO classes (name, grade_level, academic_year_id) VALUES ($1,$2,$3)
         ON CONFLICT (name, academic_year_id) DO UPDATE SET name = EXCLUDED.name RETURNING id, (xmax = 0) AS inserted`,
        [c.name, c.gradeLevel, plan.yearRow.id]);
      classId.set(c.name.toLowerCase(), rows[0].id);
      if (rows[0].inserted) createdClasses.push(c.name);
    }
    for (const r of ok) if (!r.clean.classId) r.clean.classId = classId.get(r.clean.cls.name.toLowerCase());

    // 2. new parent accounts, in one statement
    const parentId = new Map();
    if (newParents.size) {
      const list = [...newParents.values()];
      const roleId = (await client.query(`SELECT id FROM roles WHERE name = 'parent'`)).rows[0].id;
      const { rows } = await client.query(
        `INSERT INTO users (role_id, full_name, email, phone, id_number, password_hash, must_change_password)
         SELECT $1, t.full_name, t.email, t.phone, NULLIF(t.id_number, ''), t.hash, true
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[]) AS t(full_name, email, phone, id_number, hash)
         RETURNING id, email`,
        [roleId, list.map(p => p.fullName), list.map(p => p.email), list.map(p => p.phone), list.map(p => p.idNumber || ''), list.map(p => p.hash)]);
      for (const u of rows) parentId.set(u.email.toLowerCase(), u.id);
    }
    // parents who already had an account: only fill in details they were missing
    const existing = new Map();
    for (const r of ok) if (r.existingParent) { parentId.set(r.clean.parent.email, r.existingParent.id); existing.set(r.existingParent.id, r.clean.parent); }
    if (existing.size) {
      const ids = [...existing.keys()];
      await client.query(
        `UPDATE users u SET phone = COALESCE(u.phone, t.phone), id_number = COALESCE(u.id_number, NULLIF(t.id_number, '')), updated_at = now()
         FROM unnest($1::uuid[], $2::text[], $3::text[]) AS t(id, phone, id_number) WHERE u.id = t.id`,
        [ids, ids.map(i => existing.get(i).phone), ids.map(i => existing.get(i).idNumber || '')]);
    }

    // 3. the learners, in one statement
    const { rows: studentRows } = await client.query(
      `INSERT INTO students (admission_number, full_name, date_of_birth, birth_certificate_no, gender, class_id)
       SELECT t.adm, t.full_name, t.dob, t.cert, t.gender, t.class_id
       FROM unnest($1::text[], $2::text[], $3::date[], $4::text[], $5::text[], $6::int[]) AS t(adm, full_name, dob, cert, gender, class_id)
       RETURNING id, admission_number`,
      [ok.map(r => r.clean.admissionNumber), ok.map(r => r.clean.fullName), ok.map(r => r.clean.dateOfBirth),
       ok.map(r => r.clean.birthCertificateNo), ok.map(r => r.clean.gender), ok.map(r => r.clean.classId)]);
    const studentId = new Map(studentRows.map(s => [s.admission_number, s.id]));

    // 4. parent ↔ child links
    const links = ok.filter(r => r.clean.parent);
    if (links.length) {
      await client.query(
        `INSERT INTO parent_student (parent_id, student_id, relationship)
         SELECT t.parent_id, t.student_id, t.relationship
         FROM unnest($1::uuid[], $2::uuid[], $3::text[]) AS t(parent_id, student_id, relationship)
         ON CONFLICT (parent_id, student_id) DO NOTHING`,
        [links.map(r => parentId.get(r.clean.parent.email)), links.map(r => studentId.get(r.clean.admissionNumber)), links.map(r => r.clean.parent.relationship)]);
    }

    // 5. the one-time login sheet: who is new, what they log in with, which children they have
    const credentials = [...newParents.values()].map(p => ({
      parentName: p.fullName, email: p.email, phone: p.phone, temporaryPassword: p.tempPassword,
      children: ok.filter(r => r.clean.parent && r.clean.parent.email === p.email)
        .map(r => `${r.clean.fullName} (${r.clean.admissionNumber}, ${r.clean.cls.name})`).join('; '),
    })).sort((a, b) => a.parentName.localeCompare(b.parentName));

    return { saved: studentRows.length, newParents: newParents.size, linkedExistingParents: existing.size, links: links.length, createdClasses, credentials };
  });
}

// ---------------------------------------------------------------- helpers for callers --------

function csvCell(v) { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
const toCsv = (header, rows) => [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

function templateCsv() {
  return toCsv(
    ['Pupil Full Name', 'Gender', 'Grade', 'Admission Number', 'Birth Certificate Number', 'Date of Birth', 'Parent/Guardian Name', 'Parent Email', 'Parent ID Number', 'Parent Phone Number', 'Relationship to Pupil'],
    [['Amina Wanjiku Otieno', 'Female', 'Grade 4 Blue', 'GPS/2026/001', '7654321', '14/03/2016', 'Grace Wanjiku Otieno', 'grace.otieno@example.com', '23456789', '0712345678', 'Mother']]);
}

// A plain, JSON-safe version of a plan (no raw rows) for sending to the browser.
function planForClient(plan) {
  return { summary: plan.summary, problems: plan.problems, warnings: plan.warnings };
}

module.exports = { parseTable, planImport, commitImport, templateCsv, toCsv, planForClient, parseClassName, parsePhone, parseDate, MAX_ROWS,
  // shared with the marks importer so both read spreadsheets exactly the same way
  splitRecords, detectDelimiter, norm };
