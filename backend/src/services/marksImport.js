// Bulk import of marks from a spreadsheet (CSV, or rows pasted from Excel / Google Sheets).
// Used by the "Import Marks" screen for admins and teachers.
//
//   planMarksImport(db, user, text, opts)  -> plan     read + check everything, change nothing
//   commitMarksImport(plan, user, saveAs)  -> result   save the checked marks in ONE transaction
//   marksTemplateCsv(db, classId)          -> csv      a sheet to fill in, pre-filled with the class list
//
// The sheet: one row per learner (matched by ADMISSION NUMBER), one column per subject.
//
//   * A subject cell that is BLANK — or says "-", "N/A", "ABS", "absent", "x" … — means the learner
//     did not do that subject. No mark is created and nothing is graded for it. (A real 0 is a score
//     of zero and IS graded.) Existing marks are never deleted by a blank cell.
//   * Every cell that has a number is graded on the school's CBC scale (EE1 … BE2) exactly as a mark
//     typed in by hand: percentage = mark / "out of" × 100.
//   * The learner's CLASS comes from the database, so the same sheet format works for one class or
//     the whole school. Marks land in the usual assessments (class + subject + term + name), so they
//     follow the usual draft → submitted → approved workflow, and results sheets / parent views /
//     averages only ever count the subjects a learner actually has marks for.
//
// Who may import: admins (head teacher, deputy, super admin) for any class and subject; every other
// teacher only for the class + subject pairs they are assigned to teach (Subjects & Teachers) — exactly
// the rule for typing marks in by hand, so a draft made here can always be opened and sent for approval.
const AppError = require('../utils/AppError');
const { withTransaction } = require('../config/db');
const { isSchoolWide } = require('../middleware/scope');
const { calcPercentage, calcGrade } = require('../utils/grading');
const { getGradingScale } = require('./gradingScale');
const { splitRecords, detectDelimiter, norm, toCsv, parseClassName } = require('./studentImport');

const MAX_ROWS = 3000;
const SAVE_AS = ['draft', 'submit', 'approve'];

// ---------------------------------------------------------------- reading the headings ---------

const ADMISSION_HEADERS = ['admissionnumber', 'admissionno', 'admno', 'admission', 'admnumber', 'adm', 'admn'];
const NAME_HEADERS = ['pupilfullname', 'fullname', 'learnername', 'learnerfullname', 'pupilname', 'studentname', 'studentfullname', 'name', 'learner', 'pupil', 'student'];
const CLASS_HEADERS = ['grade', 'class', 'classname', 'gradeclass', 'gradeandstream', 'gradestream'];
// Columns that turn up in a typical results sheet but are not subjects. Left out without a fuss.
const NOT_SUBJECTS = new Set(['no', 'sno', 'sn', 'number', 'index', 'gender', 'sex', 'dateofbirth', 'dob', 'birthcertificatenumber', 'birthcertificateno', 'stream',
  'total', 'totals', 'totalmarks', 'mean', 'meanmarks', 'meanscore', 'meangrade', 'meanpoints', 'average', 'avg', 'averagemarks', 'overall', 'overallgrade',
  'position', 'pos', 'rank', 'classposition', 'streamposition', 'points', 'totalpoints', 'remarks', 'remark', 'comment', 'comments', 'teacherscomment']);

// "Maths" is how most people write Mathematics; the rest are matched on the subject's name or code.
const SUBJECT_ALIASES = { maths: 'mathematics', math: 'mathematics', eng: 'english', kisw: 'kiswahili', kiswa: 'kiswahili', sci: 'science', sst: 'socialstudies' };

// "Science & Technology", "Science and Technology (100)", "Mathematics marks" … -> comparable key.
function subjectKey(header) {
  let s = String(header || '').toLowerCase().replace(/[(\[][^)\]]*[)\]]/g, ' ').replace(/(?:\/|out\s*of)\s*\d+(?:\.\d+)?\s*$/, ' ').replace(/&/g, ' and ');
  let k = s.replace(/[^a-z0-9]/g, '');
  const stripped = k.replace(/(marks|mark|scores|score|percent|percentage)$/, '');
  if (stripped.length >= 3) k = stripped;
  return SUBJECT_ALIASES[k] || k;
}
// A subject that was marked out of something other than the exam's usual maximum says so in its heading:
// "Mathematics (50)", "Mathematics /50", "Mathematics [50]" or "Mathematics out of 50" -> 50.
function headerMax(header) {
  const h = String(header || '').trim();
  const m = /[(\[]\s*(?:out\s*of\s*|\/\s*)?(\d+(?:\.\d+)?)\s*[)\]]\s*$/i.exec(h) || /(?:\/|out\s*of)\s*(\d+(?:\.\d+)?)\s*$/i.exec(h);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 && v <= 9999 && Math.round(v * 100) / 100 === v ? v : null;
}
const VALID_SUBJECT_NAME = /^[A-Za-z][A-Za-z0-9 &'().\/-]{1,59}$/;
const cleanSubjectName = (h) => String(h || '').replace(/\s+/g, ' ').trim();

// Cell contents that mean "did not do this subject" (as opposed to a score).
const NOT_DONE = new Set(['', '-', '--', '–', '—', 'n/a', 'na', 'n.a', 'abs', 'ab', 'absent', 'x', 'dns', 'nd', 'notdone', 'nottaken', 'didnotsit', 'excused', 'exempt']);

// -> { skip: true } | { value } | { error }
function parseMark(raw, maxMarks) {
  const t = String(raw ?? '').trim();
  if (NOT_DONE.has(t.toLowerCase().replace(/\s+/g, ''))) return { skip: true };
  let s = t;
  if (s.endsWith('%')) {
    if (maxMarks !== 100) return { error: `"${t}" has a % sign, but this exam is out of ${maxMarks} — type the mark itself` };
    s = s.slice(0, -1).trim();
  }
  if (!/^\d{1,4}([.,]\d{1,2})?$/.test(s)) return { error: `"${t}" is not a number (leave the cell blank if the learner did not do this subject)` };
  const value = Number(s.replace(',', '.'));
  if (value > maxMarks) return { error: `${value} is more than the maximum mark (${maxMarks})` };
  return { value };
}

function cleanSettings(opts) {
  const assessmentName = String(opts.assessmentName || '').replace(/\s+/g, ' ').trim();
  if (!assessmentName) return { error: 'Type a name for this exam first (for example "End of Term 2 Exam").' };
  if (assessmentName.length > 100) return { error: 'The exam name is too long (100 characters at most).' };
  const termId = Number(opts.termId);
  if (!Number.isInteger(termId) || termId <= 0) return { error: 'Choose the term these marks belong to.' };
  const maxMarks = opts.maxMarks === undefined || opts.maxMarks === '' ? 100 : Number(opts.maxMarks);
  if (!Number.isFinite(maxMarks) || maxMarks <= 0 || maxMarks > 9999 || Math.round(maxMarks * 100) / 100 !== maxMarks) {
    return { error: 'The "out of" mark must be a number above 0 (for example 100).' };
  }
  const saveAs = opts.saveAs === undefined ? 'draft' : opts.saveAs;
  if (!SAVE_AS.includes(saveAs)) return { error: 'Unknown "save as" choice.' };
  return { assessmentName, termId, maxMarks, saveAs };
}

function readTable(text, subjects, { allowNewSubjects }) {
  const clean = String(text || '').replace(/^﻿/, '');
  if (!clean.trim()) return { fatal: 'There is nothing to import — the file or pasted text is empty.' };
  const records = splitRecords(clean, detectDelimiter(clean));
  if (records.length < 2) return { fatal: 'Only a heading row was found — there are no learners below it.' };
  if (records.length - 1 > MAX_ROWS) return { fatal: `That is more than ${MAX_ROWS} learners in one go. Split the file into smaller parts.` };

  const headers = records[0].cells.map(c => c.trim());
  const subjectByKey = new Map();
  subjects.forEach(s => { subjectByKey.set(subjectKey(s.name), s); if (s.code) subjectByKey.set(subjectKey(s.code), s); });

  let admissionCol = -1, nameCol = -1, classCol = -1;
  const subjectCols = [], ignored = [], unknown = [];
  const seen = new Map();
  let duplicate = null;
  headers.forEach((h, idx) => {
    if (!h) return;
    const n = norm(h);
    if (admissionCol < 0 && ADMISSION_HEADERS.includes(n)) { admissionCol = idx; return; }
    if (nameCol < 0 && NAME_HEADERS.includes(n)) { nameCol = idx; return; }
    if (classCol < 0 && CLASS_HEADERS.includes(n)) { classCol = idx; return; }
    if (NOT_SUBJECTS.has(n)) { ignored.push(h); return; }
    const key = subjectKey(h);
    let col = null;
    const known = subjectByKey.get(key);
    if (known) col = { idx, header: h, subjectId: known.id, name: known.name, isNew: false, key: subjectKey(known.name), max: headerMax(h) };
    else if (allowNewSubjects && VALID_SUBJECT_NAME.test(cleanSubjectName(h))) col = { idx, header: h, subjectId: null, name: cleanSubjectName(h.replace(/\s*(?:[(\[]\s*(?:out\s*of\s*|\/\s*)?\d+(?:\.\d+)?\s*[)\]]|(?:\/|out\s*of)\s*\d+(?:\.\d+)?)\s*$/i, '')), isNew: true, key, max: headerMax(h) };
    if (!col) { unknown.push(h); return; }
    if (seen.has(col.key)) { duplicate = duplicate || `Two columns (“${seen.get(col.key)}” and “${h}”) are both the subject ${col.name}. Keep one.`; return; }
    seen.set(col.key, h);
    subjectCols.push(col);
  });

  const found = headers.filter(Boolean).join(', ') || '(none)';
  if (admissionCol < 0) return { fatal: `The heading row needs an "Admission Number" column — that is how each learner is recognised. Headings found: ${found}.` };
  if (duplicate) return { fatal: duplicate };
  if (!subjectCols.length) {
    return { fatal: `No subject columns were found. Each subject needs its own column, headed with the subject's name (for example Mathematics).${unknown.length ? ` These headings are not subjects in the system: ${unknown.join(', ')}.` : ''} Headings found: ${found}.` };
  }
  return { headers, admissionCol, nameCol, classCol, subjectCols, ignored, unknown, rows: records.slice(1).map(r => ({ line: r.line, cells: r.cells })) };
}

// ---------------------------------------------------------------- planning ---------------------

const tokens = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 2);
const normClass = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Reads, cleans and checks every cell against the sheet itself and the database. Changes nothing.
// `db` is anything with .query(sql, params). `user` is { id, role }.
async function planMarksImport(db, user, text, opts = {}) {
  const admin = isSchoolWide(user.role);
  const settings = cleanSettings(opts);
  if (settings.error) return { fatal: settings.error };
  const { assessmentName, termId, maxMarks } = settings;

  const term = (await db.query(
    `SELECT t.id, ay.name || ' ' || t.name AS name FROM terms t JOIN academic_years ay ON ay.id = t.academic_year_id WHERE t.id = $1`, [termId])).rows[0];
  if (!term) return { fatal: 'That term does not exist.' };

  const subjects = (await db.query('SELECT id, name, code FROM subjects ORDER BY name')).rows;
  const table = readTable(text, subjects, { allowNewSubjects: admin && !!opts.createMissingSubjects });
  if (table.fatal) return { fatal: table.fatal };
  const { admissionCol, nameCol, classCol, subjectCols } = table;
  subjectCols.forEach(c => { c.maxMarks = c.max || maxMarks; });     // "Mathematics (50)" overrides the exam's usual maximum

  // ---- learners named in the sheet
  const adms = [...new Set(table.rows.map(r => (r.cells[admissionCol] || '').trim()).filter(Boolean))];
  const studentRows = adms.length ? (await db.query(
    `SELECT s.id, s.admission_number, s.full_name, s.status, s.class_id, c.name AS class_name
     FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE lower(s.admission_number) = ANY($1::text[])`,
    [adms.map(a => a.toLowerCase())])).rows : [];
  const byAdm = new Map(studentRows.map(s => [s.admission_number.toLowerCase(), s]));

  // ---- what this person may enter
  let assigned = new Set();
  if (!admin) {
    assigned = new Set((await db.query('SELECT class_id, subject_id FROM teacher_subjects WHERE teacher_id = $1', [user.id])).rows.map(r => `${r.class_id}:${r.subject_id}`));
  }
  const canEnter = (classId, subjectId) => admin || assigned.has(`${classId}:${subjectId}`);

  // ---- 1. every row, every cell
  const problems = [], warnings = [];
  const seenAdm = new Map();
  const entries = [];                       // one per mark: { line, studentId, classId, col, value }
  const notTaken = new Map();               // column index -> number of blank cells (learner did not do it)
  const noMarks = [];
  let validRows = 0;

  for (const r of table.rows) {
    const adm = (r.cells[admissionCol] || '').trim();
    const label = (nameCol >= 0 && (r.cells[nameCol] || '').trim()) || '';
    const prob = []; let learner = null;
    if (!adm) prob.push('admission number is missing');
    else if (seenAdm.has(adm.toLowerCase())) prob.push(`admission number ${adm} is already used on row ${seenAdm.get(adm.toLowerCase())} of this sheet`);
    else {
      seenAdm.set(adm.toLowerCase(), r.line);
      learner = byAdm.get(adm.toLowerCase()) || null;
      if (!learner) prob.push(`no learner has admission number ${adm}`);
      else if (learner.status !== 'active') prob.push(`${learner.full_name} (${adm}) is not an active learner (${learner.status})`);
      else if (!learner.class_id) prob.push(`${learner.full_name} (${adm}) is not in a class yet`);
      else {
        if (label && !tokens(label).some(t => tokens(learner.full_name).includes(t))) {
          prob.push(`the name on this row (“${label}”) does not match the learner with admission number ${adm} (${learner.full_name}) — check the admission number`);
        }
        const sheetClass = classCol >= 0 ? parseClassName(r.cells[classCol]) : null;
        if (sheetClass && normClass(sheetClass.name) !== normClass(learner.class_name)) {
          prob.push(`the sheet says ${sheetClass.name} but ${learner.full_name} is in ${learner.class_name}`);
        }
      }
    }
    if (prob.length) { problems.push({ row: r.line, learner: label || (learner && learner.full_name) || '', admissionNumber: adm, problems: prob }); continue; }

    validRows++;
    const cellProblems = []; let any = false;
    for (const col of subjectCols) {
      const m = parseMark(r.cells[col.idx], col.maxMarks);
      if (m.skip) { notTaken.set(col.idx, (notTaken.get(col.idx) || 0) + 1); continue; }
      if (m.error) { cellProblems.push(`${col.name}: ${m.error}`); continue; }
      any = true;
      entries.push({ line: r.line, studentId: learner.id, classId: learner.class_id, className: learner.class_name, col, value: m.value, maxMarks: col.maxMarks });
    }
    if (cellProblems.length) problems.push({ row: r.line, learner: learner.full_name, admissionNumber: adm, problems: cellProblems });
    if (!any && !cellProblems.length) noMarks.push({ row: r.line, learner: learner.full_name, warnings: ['no marks on this row — every subject is blank, so nothing is saved for this learner'] });
  }

  // ---- 2. group by class + subject and check each against the assessments already in the system
  const groups = new Map();
  for (const e of entries) {
    const k = `${e.classId}:${e.col.idx}`;
    if (!groups.has(k)) groups.set(k, { classId: e.classId, className: e.className, col: e.col, entries: [] });
    groups.get(k).entries.push(e);
  }
  const classIds = [...new Set([...groups.values()].map(g => g.classId))];
  const existingA = classIds.length ? (await db.query(
    `SELECT id, class_id, subject_id, status, max_marks FROM assessments WHERE term_id = $1 AND name = $2 AND class_id = ANY($3::int[])`,
    [termId, assessmentName, classIds])).rows : [];
  const existingByKey = new Map(existingA.map(a => [`${a.class_id}:${a.subject_id}`, a]));

  const groupIssues = [];
  for (const g of groups.values()) {
    const ex = g.col.subjectId ? existingByKey.get(`${g.classId}:${g.col.subjectId}`) : null;
    g.existing = ex || null;
    let reason = null;
    if (!canEnter(g.classId, g.col.subjectId)) reason = `you are not assigned to teach ${g.col.name} in ${g.className} (the head teacher can assign you under Subjects & Teachers)`;
    else if (ex && !['draft', 'rejected'].includes(ex.status)) reason = `${g.col.name} for ${g.className} is already ${ex.status} for “${assessmentName}” in ${term.name}, so its marks are locked`;
    else if (ex && Number(ex.max_marks) !== g.col.maxMarks) reason = `“${assessmentName}” for ${g.col.name} in ${g.className} already exists out of ${Number(ex.max_marks)}, but this import says out of ${g.col.maxMarks}`;
    if (reason) { g.blocked = true; groupIssues.push({ className: g.className, subject: g.col.name, marks: g.entries.length, reason }); }
  }
  const okGroups = [...groups.values()].filter(g => !g.blocked);
  const saveEntries = okGroups.flatMap(g => g.entries);

  // ---- 3. how many of these marks replace marks already saved (drafts being corrected)
  const exIds = okGroups.filter(g => g.existing).map(g => g.existing.id);
  const existingMarks = exIds.length ? (await db.query('SELECT assessment_id, student_id FROM marks WHERE assessment_id = ANY($1::uuid[])', [exIds])).rows : [];
  const hasMark = new Set(existingMarks.map(m => `${m.assessment_id}:${m.student_id}`));
  let replacing = 0;
  for (const g of okGroups) if (g.existing) for (const e of g.entries) if (hasMark.has(`${g.existing.id}:${e.studentId}`)) replacing++;

  // ---- 4. grades, for the summary and for saving
  const scale = await getGradingScale(db);
  const gradeCounts = new Map();
  for (const e of saveEntries) {
    e.pct = calcPercentage(e.value, e.maxMarks);
    e.grade = calcGrade(e.pct, scale);
    gradeCounts.set(e.grade || '—', (gradeCounts.get(e.grade || '—') || 0) + 1);
  }
  const gradeOrder = [...scale].sort((a, b) => b.min - a.min).map(b => b.grade);
  const gradeList = [...gradeCounts.entries()].sort((a, b) => (gradeOrder.indexOf(a[0]) + 99 * (gradeOrder.indexOf(a[0]) < 0)) - (gradeOrder.indexOf(b[0]) + 99 * (gradeOrder.indexOf(b[0]) < 0)))
    .map(([grade, count]) => ({ grade, count }));

  // ---- 5. summary
  const perSubject = subjectCols.map(col => ({
    name: col.name, isNew: col.isNew, outOf: col.maxMarks,
    marks: saveEntries.filter(e => e.col.idx === col.idx).length,
    notTaken: notTaken.get(col.idx) || 0,
  }));
  const perClassMap = new Map();
  for (const e of saveEntries) {
    if (!perClassMap.has(e.className)) perClassMap.set(e.className, { name: e.className, learners: new Set(), marks: 0 });
    const c = perClassMap.get(e.className); c.learners.add(e.studentId); c.marks++;
  }
  const perClass = [...perClassMap.values()].map(c => ({ name: c.name, learners: c.learners.size, marks: c.marks }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const newSubjects = subjectCols.filter(c => c.isNew && saveEntries.some(e => e.col.idx === c.idx)).map(c => c.name);
  const toCreate = okGroups.filter(g => !g.existing).length;

  const summary = {
    rows: table.rows.length,
    learnersWithMarks: new Set(saveEntries.map(e => e.studentId)).size,
    rowsWithProblems: new Set(problems.map(p => p.row)).size,
    rowsWithNoMarks: noMarks.length,
    marksToSave: saveEntries.length,
    marksReplacing: replacing,
    notTakenCells: [...notTaken.values()].reduce((a, b) => a + b, 0),
    subjects: perSubject, classes: perClass, grades: gradeList,
    assessmentsToCreate: toCreate, assessmentsToUpdate: okGroups.length - toCreate,
    newSubjects, unknownColumns: table.unknown, ignoredColumns: table.ignored,
    term: term.name, assessmentName, maxMarks, saveAs: settings.saveAs,
    problemCount: problems.length + groupIssues.length,
  };
  const blocking = problems.length > 0 || groupIssues.length > 0;
  return { fatal: null, settings, term, summary, problems, groupIssues, warnings: noMarks, entries: saveEntries, groups: okGroups, subjectCols, blocking, admin };
}

// ---------------------------------------------------------------- committing -------------------

// Saves every checked mark in one transaction: new subjects (admin only), the assessments, the marks
// (graded), then — if asked — submits or approves those assessments. Returns what happened.
async function commitMarksImport(plan, user, saveAs) {
  if (!['draft', 'submit', 'approve'].includes(saveAs)) throw new AppError('Unknown "save as" choice.', 422, 'BAD_SAVE_AS');
  if (saveAs === 'approve' && !isSchoolWide(user.role)) throw new AppError('Only the head teacher, deputy or an admin can approve results.', 403, 'FORBIDDEN');
  const { assessmentName, termId } = plan.settings;

  return withTransaction(async (client) => {
    // 1. subjects that don't exist yet (only an admin can get this far)
    const createdSubjects = [];
    const subjectId = new Map();            // column index -> subject id
    for (const col of plan.subjectCols) if (col.subjectId) subjectId.set(col.idx, col.subjectId);
    for (const col of plan.subjectCols.filter(c => c.isNew && plan.entries.some(e => e.col.idx === c.idx))) {
      const { rows } = await client.query(
        `INSERT INTO subjects (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id, (xmax = 0) AS inserted`, [col.name]);
      subjectId.set(col.idx, rows[0].id);
      if (rows[0].inserted) createdSubjects.push(col.name);
    }

    // 2. one assessment per class + subject (created if new; existing drafts are reused)
    const gl = plan.groups.map(g => ({ classId: g.classId, subjectId: subjectId.get(g.col.idx), maxMarks: g.col.maxMarks }));
    const { rows: aRows } = await client.query(
      `INSERT INTO assessments (class_id, subject_id, term_id, name, max_marks, created_by)
       SELECT t.class_id, t.subject_id, $4::int, $5::text, t.max_marks, $6::uuid FROM unnest($1::int[], $2::int[], $3::numeric[]) AS t(class_id, subject_id, max_marks)
       ON CONFLICT (class_id, subject_id, term_id, name) DO UPDATE SET updated_at = now()
       RETURNING id, class_id, subject_id, status, (xmax = 0) AS inserted`,
      [gl.map(g => g.classId), gl.map(g => g.subjectId), gl.map(g => g.maxMarks), termId, assessmentName, user.id]);
    const aId = new Map(aRows.map(a => [`${a.class_id}:${a.subject_id}`, a]));
    for (const a of aRows) {
      if (!a.inserted && !['draft', 'rejected'].includes(a.status)) {
        throw new AppError('One of these exams was submitted or approved while you were importing. Check the sheet again.', 409, 'INVALID_STATE');
      }
    }
    const created = aRows.filter(a => a.inserted).length;

    // 3. the marks, with their percentage and CBC grade
    const rows = plan.entries.map(e => ({ a: aId.get(`${e.classId}:${subjectId.get(e.col.idx)}`).id, e }));
    await client.query(
      `INSERT INTO marks (assessment_id, student_id, marks_obtained, percentage, grade, entered_by)
       SELECT t.a, t.s, t.m, t.p, t.g, $6::uuid
       FROM unnest($1::uuid[], $2::uuid[], $3::numeric[], $4::numeric[], $5::text[]) AS t(a, s, m, p, g)
       ON CONFLICT (assessment_id, student_id) DO UPDATE SET
         marks_obtained = EXCLUDED.marks_obtained, percentage = EXCLUDED.percentage, grade = EXCLUDED.grade, updated_at = now()`,
      [rows.map(r => r.a), rows.map(r => r.e.studentId), rows.map(r => r.e.value), rows.map(r => r.e.pct), rows.map(r => r.e.grade), user.id]);

    // 4. send for approval / approve, if that was chosen
    const ids = aRows.map(a => a.id);
    if (saveAs === 'submit') {
      await client.query(`UPDATE assessments SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE id = ANY($1::uuid[]) AND status IN ('draft','rejected')`, [ids]);
    } else if (saveAs === 'approve') {
      await client.query(
        `UPDATE assessments SET status = 'approved', submitted_at = COALESCE(submitted_at, now()), reviewed_by = $2, reviewed_at = now(),
           review_comment = 'Approved when the marks were imported', updated_at = now()
         WHERE id = ANY($1::uuid[]) AND status IN ('draft','rejected')`, [ids, user.id]);
    }
    return { saved: plan.entries.length, assessments: aRows.length, assessmentsCreated: created, createdSubjects, status: saveAs === 'draft' ? 'draft' : saveAs === 'submit' ? 'submitted' : 'approved' };
  });
}

// ---------------------------------------------------------------- helpers for callers ----------

// A sheet ready to fill in: with a class, its learners are already listed and every subject in the
// school has a column; without one, a small example. Blank = did not do that subject.
async function marksTemplateCsv(db, classId) {
  const subjects = (await db.query('SELECT name FROM subjects ORDER BY name')).rows.map(r => r.name);
  if (classId) {
    const learners = (await db.query(`SELECT admission_number, full_name FROM students WHERE class_id = $1 AND status = 'active' ORDER BY full_name`, [classId])).rows;
    return toCsv(['Admission Number', 'Pupil Full Name', ...subjects], learners.map(l => [l.admission_number, l.full_name, ...subjects.map(() => '')]));
  }
  const cols = subjects.length ? subjects.slice(0, 5) : ['Mathematics', 'English', 'Science'];
  return toCsv(['Admission Number', 'Pupil Full Name', ...cols], [
    ['GPS/2026/001', 'Amina Wanjiku Otieno', ...cols.map((_, i) => String(78 - i * 9))],
    ['GPS/2026/002', 'Brian Kiprop Mutua', ...cols.map((_, i) => (i === cols.length - 1 ? '' : String(64 + i * 5)))],   // left the last subject blank: not taken
  ]);
}

// JSON-safe view of a plan for the browser (no raw entries).
function marksPlanForClient(plan) {
  return { summary: plan.summary, problems: plan.problems.slice(0, 300), groupIssues: plan.groupIssues, warnings: plan.warnings.slice(0, 100), blocking: plan.blocking };
}

module.exports = { planMarksImport, commitMarksImport, marksTemplateCsv, marksPlanForClient, parseMark, subjectKey, SAVE_AS, MAX_ROWS };
