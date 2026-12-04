// Admin bulk exports. Each dataset below is one query + column list that becomes one (or two)
// sheets of a single Excel workbook. Datasets never include password hashes or login secrets.
//
// termId: a number limits term-based datasets (results, marks, attendance, fees, payments,
// expenses) to that term; null means all terms.
const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const { calcPoints } = require('../utils/grading');
const { getGradingScale } = require('./gradingScale');
const { loadClassResults } = require('./results');
const { getSchoolProfile } = require('./schoolProfile');
const { table, groupedTable } = require('./xlsx');
const { classResultsSheet, gradingScaleSheet, infoSheet, nairobiNow } = require('./resultsSheets');

const ATTENDANCE_ROW_CAP = 60000;   // keeps the in-memory workbook within a small server's limits
const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const prettyRole = (r) => String(r || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const TERM_LABEL = `ay.name || ' ' || t.name`;

const DATASETS = {
  learners: {
    group: 'People', title: 'Learners',
    description: 'Every learner with admission no., birth certificate entry no., class, class teacher, date of birth and status.',
    async build() {
      const { rows } = await query(
        `SELECT s.admission_number, s.full_name, s.birth_certificate_no, c.name AS class_name, ct.full_name AS class_teacher,
                s.gender, to_char(s.date_of_birth, 'YYYY-MM-DD') AS dob, s.house_team, s.status,
                to_char(s.created_at, 'YYYY-MM-DD') AS registered,
                (SELECT COUNT(*) FROM parent_student ps WHERE ps.student_id = s.id)::int AS parents
         FROM students s LEFT JOIN classes c ON c.id = s.class_id LEFT JOIN users ct ON ct.id = c.class_teacher_id
         ORDER BY c.grade_level, c.name, s.full_name`);
      return [table('Learners', [
        { header: 'Adm No', key: 'admission_number', width: 16 }, { header: 'Learner', key: 'full_name', width: 28 },
        { header: 'Birth Cert Entry No', key: 'birth_certificate_no', width: 20 }, { header: 'Class', key: 'class_name', width: 16 },
        { header: 'Class Teacher', key: 'class_teacher', width: 24 }, { header: 'Gender', key: 'gender', width: 9 },
        { header: 'Date of Birth', key: 'dob', width: 13 }, { header: 'House', key: 'house_team', width: 12 },
        { header: 'Status', key: 'status', width: 12 }, { header: 'Registered', key: 'registered', width: 12 },
        { header: 'Parents Linked', key: 'parents', width: 9, type: 'int' },
      ], rows, { stickyColumns: 2 })];
    },
  },

  parents: {
    group: 'People', title: 'Parents & guardians',
    description: 'Name, relationship, email, phone and ID number for each learner’s parents/guardians. Never includes passwords.',
    async build() {
      const { rows } = await query(
        `SELECT s.admission_number, s.full_name AS learner, c.name AS class_name, u.full_name AS parent, ps.relationship,
                u.email, u.phone, u.id_number, CASE WHEN u.is_active THEN 'Yes' ELSE 'No' END AS active,
                to_char(u.last_login_at, 'YYYY-MM-DD HH24:MI') AS last_login
         FROM parent_student ps JOIN students s ON s.id = ps.student_id JOIN users u ON u.id = ps.parent_id
         LEFT JOIN classes c ON c.id = s.class_id
         ORDER BY c.grade_level, c.name, s.full_name, u.full_name`);
      return [table('Parents & Guardians', [
        { header: 'Learner', key: 'learner', width: 28 }, { header: 'Adm No', key: 'admission_number', width: 16 },
        { header: 'Class', key: 'class_name', width: 16 }, { header: 'Parent / Guardian', key: 'parent', width: 26 },
        { header: 'Relationship', key: 'relationship', width: 14 }, { header: 'Email', key: 'email', width: 30 },
        { header: 'Phone', key: 'phone', width: 16 }, { header: 'ID Number', key: 'id_number', width: 14 },
        { header: 'Account Active', key: 'active', width: 10 }, { header: 'Last Login', key: 'last_login', width: 18 },
      ], rows, { stickyColumns: 1 })];
    },
  },

  staff: {
    group: 'People', title: 'Staff',
    description: 'Teachers, head/deputy, finance and admin accounts: role, email, phone, status and last login.',
    async build() {
      const { rows } = await query(
        `SELECT u.full_name, r.name AS role, u.email, u.phone, CASE WHEN u.is_active THEN 'Yes' ELSE 'No' END AS active,
                (SELECT string_agg(c.name, ', ' ORDER BY c.name) FROM classes c WHERE c.class_teacher_id = u.id) AS class_teacher_of,
                to_char(u.last_login_at, 'YYYY-MM-DD HH24:MI') AS last_login, to_char(u.created_at, 'YYYY-MM-DD') AS created
         FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name <> 'parent' AND u.deleted_at IS NULL ORDER BY r.name, u.full_name`);
      return [table('Staff', [
        { header: 'Name', key: 'full_name', width: 26 }, { header: 'Role', key: 'role', width: 22 },
        { header: 'Email', key: 'email', width: 34 }, { header: 'Phone', key: 'phone', width: 16 },
        { header: 'Active', key: 'active', width: 8 }, { header: 'Class Teacher Of', key: 'class_teacher_of', width: 22 },
        { header: 'Last Login', key: 'last_login', width: 18 }, { header: 'Created', key: 'created', width: 12 },
      ], rows.map(r => ({ ...r, role: prettyRole(r.role) })), { stickyColumns: 1 })];
    },
  },

  classes: {
    group: 'Academics', title: 'Classes & class teachers',
    description: 'Every class with its class teacher and number of active learners.',
    async build() {
      const { rows } = await query(
        `SELECT c.name, c.grade_level, ay.name AS year, ct.full_name AS class_teacher,
                (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.status = 'active')::int AS learners
         FROM classes c LEFT JOIN academic_years ay ON ay.id = c.academic_year_id LEFT JOIN users ct ON ct.id = c.class_teacher_id
         ORDER BY c.grade_level, c.name`);
      return [table('Classes', [
        { header: 'Class', key: 'name', width: 18 }, { header: 'Grade Level', key: 'grade_level', width: 12 },
        { header: 'Year', key: 'year', width: 8 }, { header: 'Class Teacher', key: 'class_teacher', width: 26 },
        { header: 'Active Learners', key: 'learners', width: 10, type: 'int' },
      ], rows)];
    },
  },

  assignments: {
    group: 'Academics', title: 'Subjects & teaching assignments',
    description: 'The subject list, and which teacher teaches which subject in which class.',
    async build() {
      const [subjects, assigned] = await Promise.all([
        query('SELECT name, code FROM subjects ORDER BY name'),
        query(`SELECT c.name AS class_name, sub.name AS subject, u.full_name AS teacher,
                      CASE WHEN c.class_teacher_id = u.id THEN 'Class teacher' ELSE 'Subject teacher' END AS role_in_class
               FROM teacher_subjects ts JOIN classes c ON c.id = ts.class_id JOIN subjects sub ON sub.id = ts.subject_id
               JOIN users u ON u.id = ts.teacher_id ORDER BY c.grade_level, c.name, sub.name`),
      ]);
      return [
        table('Subjects', [{ header: 'Subject', key: 'name', width: 26 }, { header: 'Code', key: 'code', width: 10 }], subjects.rows),
        table('Teaching Assignments', [
          { header: 'Class', key: 'class_name', width: 18 }, { header: 'Subject', key: 'subject', width: 22 },
          { header: 'Teacher', key: 'teacher', width: 26 }, { header: 'Role in Class', key: 'role_in_class', width: 16 },
        ], assigned.rows),
      ];
    },
  },

  timetable: {
    group: 'Academics', title: 'Timetable',
    description: 'Every timetable slot: class, day, time, subject and teacher.',
    async build() {
      const { rows } = await query(
        `SELECT c.name AS class_name, ts.day_of_week, to_char(ts.start_time, 'HH24:MI') AS start_time, to_char(ts.end_time, 'HH24:MI') AS end_time,
                sub.name AS subject, u.full_name AS teacher
         FROM timetable_slots ts JOIN classes c ON c.id = ts.class_id JOIN subjects sub ON sub.id = ts.subject_id JOIN users u ON u.id = ts.teacher_id
         ORDER BY c.grade_level, c.name, ts.day_of_week, ts.start_time`);
      return [table('Timetable', [
        { header: 'Class', key: 'class_name', width: 18 }, { header: 'Day', key: 'day', width: 12 },
        { header: 'Start', key: 'start_time', width: 8 }, { header: 'End', key: 'end_time', width: 8 },
        { header: 'Subject', key: 'subject', width: 22 }, { header: 'Teacher', key: 'teacher', width: 26 },
      ], rows.map(r => ({ ...r, day: DAYS[r.day_of_week] })))];
    },
  },

  results: {
    group: 'Academics', needsTerm: true, title: 'Class result sheets',
    description: 'One sheet per class: each learner’s subject averages with CBC grades, total points, mean grade and position (approved results only).',
    async build({ termId }) {
      if (!termId) throw new AppError('Choose a single term for the class result sheets.', 422, 'TERM_REQUIRED');
      const scale = await getGradingScale();
      const { rows: classes } = await query('SELECT id FROM classes ORDER BY grade_level, name');
      const sheets = [];
      for (const c of classes) {
        const r = await loadClassResults(c.id, termId, scale);
        sheets.push(classResultsSheet(r, `Results - ${r.class.name}`));
      }
      return [...sheets, gradingScaleSheet(scale)];
    },
  },

  marks: {
    group: 'Academics', needsTerm: true, title: 'All marks (detailed)',
    description: 'Every mark ever entered: learner, subject, assessment, score, %, CBC grade, points and approval status.',
    async build({ termId }) {
      const scale = await getGradingScale();
      const { rows } = await query(
        `SELECT ${TERM_LABEL} AS term, c.name AS class_name, s.full_name, s.admission_number, sub.name AS subject, a.name AS assessment,
                m.marks_obtained::float AS marks, a.max_marks::float AS out_of, m.percentage::float AS pct, m.grade, a.status,
                m.teacher_comment AS comment, e.full_name AS entered_by
         FROM marks m JOIN assessments a ON a.id = m.assessment_id JOIN students s ON s.id = m.student_id
         JOIN classes c ON c.id = a.class_id JOIN subjects sub ON sub.id = a.subject_id
         JOIN terms t ON t.id = a.term_id JOIN academic_years ay ON ay.id = t.academic_year_id JOIN users e ON e.id = m.entered_by
         WHERE ($1::int IS NULL OR a.term_id = $1)
         ORDER BY t.start_date, c.name, s.full_name, sub.name, a.created_at`, [termId]);
      // One block per class and term, each under a bold, centred, merged heading ("Grade 5 Green — 2026 Term 2"),
      // so the class and term are said once at the top instead of in every row. (Rows arrive ordered by term, then class.)
      const groups = [];
      for (const r of rows) {
        const title = `${r.class_name} — ${r.term}`;
        let g = groups[groups.length - 1];
        if (!g || g.title !== title) { g = { title, rows: [] }; groups.push(g); }
        g.rows.push({ ...r, points: calcPoints(r.pct, scale) });
      }
      return [groupedTable('All Marks', [
        { header: 'Learner', key: 'full_name', width: 28 }, { header: 'Adm No', key: 'admission_number', width: 16 },
        { header: 'Subject', key: 'subject', width: 18 }, { header: 'Assessment', key: 'assessment', width: 24 },
        { header: 'Marks', key: 'marks', width: 8, type: 'number' }, { header: 'Out of', key: 'out_of', width: 8, type: 'number' },
        { header: '%', key: 'pct', width: 8, type: 'pct' }, { header: 'Grade', key: 'grade', width: 8, type: 'grade' },
        { header: 'Points', key: 'points', width: 8, type: 'int' }, { header: 'Status', key: 'status', width: 11 },
        { header: 'Teacher Comment', key: 'comment', width: 36 }, { header: 'Entered By', key: 'entered_by', width: 22 },
      ], groups, { stickyColumns: 2 })];
    },
  },

  attendance: {
    group: 'Academics', needsTerm: true, title: 'Attendance',
    description: `Daily attendance records for the term (for all terms: the most recent ${ATTENDANCE_ROW_CAP.toLocaleString('en-GB')} records).`,
    async build({ termId, notes }) {
      const { rows } = await query(
        `SELECT to_char(a.date, 'YYYY-MM-DD') AS date, c.name AS class_name, s.full_name, s.admission_number, a.status, a.remark
         FROM attendance a JOIN students s ON s.id = a.student_id JOIN classes c ON c.id = a.class_id
         WHERE ($1::int IS NULL OR a.date BETWEEN (SELECT start_date FROM terms WHERE id = $1) AND (SELECT end_date FROM terms WHERE id = $1))
         ORDER BY a.date DESC, c.name, s.full_name LIMIT $2`, [termId, ATTENDANCE_ROW_CAP + 1]);
      let list = rows;
      if (list.length > ATTENDANCE_ROW_CAP) {
        list = list.slice(0, ATTENDANCE_ROW_CAP);
        notes.push(`Attendance was cut to the most recent ${ATTENDANCE_ROW_CAP.toLocaleString('en-GB')} records. Choose a single term to get all of that term's records.`);
      }
      list.reverse();   // chronological, oldest first
      return [table('Attendance', [
        { header: 'Date', key: 'date', width: 12 }, { header: 'Class', key: 'class_name', width: 16 },
        { header: 'Learner', key: 'full_name', width: 28 }, { header: 'Adm No', key: 'admission_number', width: 16 },
        { header: 'Status', key: 'status', width: 10 }, { header: 'Remark', key: 'remark', width: 36 },
      ], list)];
    },
  },

  fees: {
    group: 'Money', needsTerm: true, title: 'Fee balances',
    description: 'For each learner and term: fees required, paid and balance.',
    async build({ termId }) {
      const { rows } = await query(
        `SELECT ${TERM_LABEL} AS term, c.name AS class_name, s.full_name, s.admission_number,
                COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs WHERE fs.class_id = s.class_id AND fs.term_id = t.id), 0)::float AS required,
                COALESCE((SELECT SUM(p.amount) FROM fee_payments p WHERE p.student_id = s.id AND p.term_id = t.id), 0)::float AS paid
         FROM students s JOIN classes c ON c.id = s.class_id CROSS JOIN terms t JOIN academic_years ay ON ay.id = t.academic_year_id
         WHERE s.status = 'active' AND ($1::int IS NULL OR t.id = $1)
           AND EXISTS (SELECT 1 FROM fee_structures fs WHERE fs.class_id = s.class_id AND fs.term_id = t.id)
         ORDER BY t.start_date, c.name, s.full_name`, [termId]);
      return [table('Fee Balances', [
        { header: 'Term', key: 'term', width: 14 }, { header: 'Class', key: 'class_name', width: 16 },
        { header: 'Learner', key: 'full_name', width: 28 }, { header: 'Adm No', key: 'admission_number', width: 16 },
        { header: 'Required (KES)', key: 'required', width: 15, type: 'money' }, { header: 'Paid (KES)', key: 'paid', width: 15, type: 'money' },
        { header: 'Balance (KES)', key: 'balance', width: 15, type: 'money' },
      ], rows.map(r => ({ ...r, balance: Math.round((r.required - r.paid) * 100) / 100 })), { stickyColumns: 3 })];
    },
  },

  payments: {
    group: 'Money', needsTerm: true, title: 'Fee payments received',
    description: 'Every fee payment: date, learner, amount, method, reference and who recorded it.',
    async build({ termId }) {
      const { rows } = await query(
        `SELECT to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, s.full_name, s.admission_number, c.name AS class_name, ${TERM_LABEL} AS term,
                p.amount::float AS amount, p.method, p.reference, u.full_name AS recorded_by
         FROM fee_payments p JOIN students s ON s.id = p.student_id LEFT JOIN classes c ON c.id = s.class_id
         JOIN terms t ON t.id = p.term_id JOIN academic_years ay ON ay.id = t.academic_year_id JOIN users u ON u.id = p.recorded_by
         WHERE ($1::int IS NULL OR p.term_id = $1) ORDER BY p.paid_on, s.full_name`, [termId]);
      return [table('Fee Payments', [
        { header: 'Date Paid', key: 'paid_on', width: 12 }, { header: 'Learner', key: 'full_name', width: 28 },
        { header: 'Adm No', key: 'admission_number', width: 16 }, { header: 'Class', key: 'class_name', width: 16 },
        { header: 'Term', key: 'term', width: 14 }, { header: 'Amount (KES)', key: 'amount', width: 15, type: 'money' },
        { header: 'Method', key: 'method', width: 12 }, { header: 'Reference', key: 'reference', width: 18 },
        { header: 'Recorded By', key: 'recorded_by', width: 22 },
      ], rows)];
    },
  },

  expenses: {
    group: 'Money', needsTerm: true, title: 'Expenditure',
    description: 'Money out: category, description, amount and who recorded it.',
    async build({ termId }) {
      const { rows } = await query(
        `SELECT to_char(e.expense_date, 'YYYY-MM-DD') AS expense_date, e.category, e.description, e.amount::float AS amount,
                COALESCE(${TERM_LABEL}, '') AS term, u.full_name AS recorded_by
         FROM expenses e LEFT JOIN terms t ON t.id = e.term_id LEFT JOIN academic_years ay ON ay.id = t.academic_year_id
         JOIN users u ON u.id = e.recorded_by
         WHERE ($1::int IS NULL OR e.term_id = $1) ORDER BY e.expense_date, e.id`, [termId]);
      return [table('Expenditure', [
        { header: 'Date', key: 'expense_date', width: 12 }, { header: 'Category', key: 'category', width: 20 },
        { header: 'Description', key: 'description', width: 40 }, { header: 'Amount (KES)', key: 'amount', width: 15, type: 'money' },
        { header: 'Term', key: 'term', width: 14 }, { header: 'Recorded By', key: 'recorded_by', width: 22 },
      ], rows)];
    },
  },

  enquiries: {
    group: 'Office', title: 'Admission applications & messages',
    description: 'Applications for new learners and messages sent through the public website.',
    async build() {
      const [adm, msg] = await Promise.all([
        query(`SELECT to_char(e.created_at, 'YYYY-MM-DD HH24:MI') AS received, e.guardian_name, e.child_name, e.grade_applied, e.phone, e.status,
                      CASE WHEN s.id IS NULL THEN '' ELSE s.admission_number || ' — ' || c.name END AS admitted_as
               FROM admission_enquiries e LEFT JOIN students s ON s.id = e.student_id LEFT JOIN classes c ON c.id = s.class_id
               ORDER BY e.created_at DESC`),
        query(`SELECT to_char(created_at, 'YYYY-MM-DD HH24:MI') AS received, name, email, message, status
               FROM contact_messages ORDER BY created_at DESC`),
      ]);
      return [
        table('Admission Applications', [
          { header: 'Received', key: 'received', width: 18 }, { header: 'Parent / Guardian', key: 'guardian_name', width: 26 },
          { header: 'Child', key: 'child_name', width: 26 }, { header: 'Grade Applied', key: 'grade_applied', width: 14 },
          { header: 'Phone', key: 'phone', width: 16 }, { header: 'Status', key: 'status', width: 11 },
          { header: 'Admitted As', key: 'admitted_as', width: 30 },
        ], adm.rows),
        table('Contact Messages', [
          { header: 'Received', key: 'received', width: 18 }, { header: 'Name', key: 'name', width: 24 },
          { header: 'Email', key: 'email', width: 30 }, { header: 'Message', key: 'message', width: 70 },
          { header: 'Status', key: 'status', width: 11 },
        ], msg.rows),
      ];
    },
  },
};

const catalog = () => Object.entries(DATASETS).map(([key, d]) => ({
  key, group: d.group, title: d.title, description: d.description, needsTerm: !!d.needsTerm,
}));

// Builds the workbook's sheets: a Summary sheet first, then each requested dataset in catalogue order.
async function buildWorkbookSheets({ sections, termId, generatedBy }) {
  const unknown = sections.filter(s => !DATASETS[s]);
  if (unknown.length) throw new AppError(`Unknown section(s): ${unknown.join(', ')}.`, 422, 'UNKNOWN_SECTION');
  const ordered = Object.keys(DATASETS).filter(k => sections.includes(k));
  if (!ordered.length) throw new AppError('Choose at least one section to download.', 422, 'NO_SECTIONS');

  let termName = 'All terms';
  if (termId) {
    const t = await query(`SELECT ay.name || ' ' || t.name AS name FROM terms t JOIN academic_years ay ON ay.id = t.academic_year_id WHERE t.id = $1`, [termId]);
    if (!t.rows[0]) throw new AppError('Term not found.', 404, 'NOT_FOUND');
    termName = t.rows[0].name;
  }

  const notes = [];
  const sheets = [];
  const contents = [];
  for (const key of ordered) {
    const built = await DATASETS[key].build({ termId, notes });
    built.forEach(s => contents.push([s.sheet, `${s.rowCount} row${s.rowCount === 1 ? '' : 's'}`]));
    sheets.push(...built);
  }

  const school = await getSchoolProfile();
  const summary = infoSheet('Summary', [
    ['School', school.name], ['Generated', nairobiNow()], ['Generated by', generatedBy],
    ['Term filter', ordered.some(k => DATASETS[k].needsTerm) ? termName : 'Not applicable'],
    ['', ''], ['SHEET', 'CONTENTS'], ...contents,
  ], [
    'CONFIDENTIAL — contains personal data about children, parents and staff. Store it securely and share it only with people who need it.',
    'Passwords are never included: they are stored as one-way hashes that nobody can read back.',
    ...notes,
  ]);
  return { sheets: [summary, ...sheets], sections: ordered, termName, rows: contents };
}

module.exports = { DATASETS, catalog, buildWorkbookSheets, ATTENDANCE_ROW_CAP };
