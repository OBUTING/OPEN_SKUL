const { query } = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const PDFDocument = require('pdfkit');
const { isSchoolWide, assertCanAccessStudent, assertTeacherAssignedToClass } = require('../middleware/scope');
const { getGradingScale } = require('../services/gradingScale');
const { loadClassResults } = require('../services/results');
const { classWorkbookSheets } = require('../services/resultsSheets');
const { getSchoolProfile } = require('../services/schoolProfile');
const { sendWorkbook } = require('../services/xlsx');

const scaleLegend = (scale) => [...scale].sort((a, b) => b.min - a.min)
  .map(b => `${b.grade} ${b.min}-${b.max}%${b.points != null ? ` (${b.points})` : ''}`).join('   ');

const getSchoolSummary = asyncHandler(async (req, res) => {
  const [learners, parents, teachers, pendingApprovals, currentTermRow, newEnquiries] = await Promise.all([
    query(`SELECT COUNT(*) FROM students WHERE status = 'active'`),
    query(`SELECT COUNT(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'parent' AND u.is_active`),
    query(`SELECT COUNT(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name IN ('teacher','senior_teacher') AND u.is_active`),
    query(`SELECT COUNT(*) FROM assessments WHERE status = 'submitted'`),
    query(`SELECT id FROM terms WHERE is_current = true LIMIT 1`),
    query(`SELECT (SELECT COUNT(*) FROM admission_enquiries WHERE status = 'new') +
                  (SELECT COUNT(*) FROM contact_messages WHERE status = 'new') AS count`),
  ]);

  let fees = { totalRequired: 0, totalPaid: 0 };
  if (currentTermRow.rows[0]) {
    const termId = currentTermRow.rows[0].id;
    const [required, paid] = await Promise.all([
      query(
        `SELECT COALESCE(SUM(fs.amount * cls.cnt),0) AS total FROM fee_structures fs
         JOIN (SELECT class_id, COUNT(*) AS cnt FROM students WHERE status='active' GROUP BY class_id) cls
           ON cls.class_id = fs.class_id
         WHERE fs.term_id = $1`, [termId]),
      query(`SELECT COALESCE(SUM(amount),0) AS total FROM fee_payments WHERE term_id = $1`, [termId]),
    ]);
    fees = { totalRequired: Number(required.rows[0].total), totalPaid: Number(paid.rows[0].total) };
  }

  const attendanceRows = await query(
    `SELECT status, COUNT(*) AS count FROM attendance WHERE date >= CURRENT_DATE - INTERVAL '30 days' GROUP BY status`
  );
  const counts = { present: 0, absent: 0, late: 0 };
  attendanceRows.rows.forEach(r => { counts[r.status] = Number(r.count); });
  const total = counts.present + counts.absent + counts.late;
  const attendanceRate = total > 0 ? Math.round(((counts.present + counts.late) / total) * 10000) / 100 : null;

  res.json({
    learnerCount: Number(learners.rows[0].count),
    parentCount: Number(parents.rows[0].count),
    teacherCount: Number(teachers.rows[0].count),
    pendingApprovals: Number(pendingApprovals.rows[0].count),
    newEnquiries: Number(newEnquiries.rows[0].count),
    feesCollected: fees.totalPaid,
    feesOutstanding: Math.round((fees.totalRequired - fees.totalPaid) * 100) / 100,
    schoolWideAttendanceRate: attendanceRate,
  });
});

const getClassPerformanceReport = asyncHandler(async (req, res) => {
  const { classId, termId } = req.query;
  const { rows } = await query(
    `SELECT sub.name AS subject, a.name AS assessment,
            ROUND(AVG(m.percentage), 2) AS class_average, COUNT(m.id) AS learners_assessed
     FROM assessments a
     JOIN subjects sub ON sub.id = a.subject_id
     JOIN marks m ON m.assessment_id = a.id
     WHERE a.class_id = $1 AND a.term_id = $2 AND a.status = 'approved'
     GROUP BY sub.name, a.name ORDER BY sub.name, a.name`,
    [classId, termId]
  );
  if (req.query.format === 'csv') {
    const header = 'subject,assessment,class_average,learners_assessed';
    const lines = rows.map(r => `${r.subject},${r.assessment},${r.class_average},${r.learners_assessed}`);
    res.set('Content-Type', 'text/csv');
    res.set('Content-Disposition', 'attachment; filename="class-performance.csv"');
    return res.send([header, ...lines].join('\n'));
  }
  res.json({ report: rows });
});

// One student's official results. Only APPROVED marks appear — same gate as the parent-facing
// marks endpoint — so a downloaded PDF can never show a still-pending draft.
const getStudentResultsPdf = asyncHandler(async (req, res) => {
  const { id: studentId } = req.params;
  await assertCanAccessStudent(req.user, studentId);

  const studentRows = await query(
    `SELECT s.full_name, s.admission_number, c.name AS class_name
     FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE s.id = $1`, [studentId]);
  if (!studentRows.rows[0]) throw new AppError('Student not found.', 404, 'NOT_FOUND');
  const student = studentRows.rows[0];

  const marksRows = await query(
    `SELECT m.marks_obtained, m.percentage, m.grade, sub.name AS subject_name, a.name AS assessment_name,
            a.max_marks, t.name AS term_name
     FROM marks m
     JOIN assessments a ON a.id = m.assessment_id
     JOIN subjects sub ON sub.id = a.subject_id
     JOIN terms t ON t.id = a.term_id
     WHERE m.student_id = $1 AND a.status = 'approved'
     ORDER BY t.start_date, sub.name`, [studentId]);

  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${student.admission_number}-results.pdf"`);

  const school = await getSchoolProfile();
  const doc = new PDFDocument({ margin: 50 });
  doc.pipe(res);
  doc.fontSize(16).text(school.name, { align: 'center' });
  doc.fontSize(11).fillColor('#555').text('Official Results Report', { align: 'center' });
  doc.moveDown(1.5);
  doc.fillColor('#000').fontSize(11);
  doc.text(`Name: ${student.full_name}`);
  doc.text(`Admission No: ${student.admission_number}`);
  doc.text(`Class: ${student.class_name || '-'}`);
  doc.text(`Generated: ${new Date().toLocaleDateString()}`);
  doc.moveDown();

  const cols = [
    { label: 'Term', x: 50, w: 85 }, { label: 'Subject', x: 135, w: 110 },
    { label: 'Assessment', x: 245, w: 130 }, { label: 'Score', x: 375, w: 80 }, { label: 'Grade', x: 455, w: 60 },
  ];
  let y = doc.y;
  doc.fontSize(9).fillColor('#1F4D3A');
  cols.forEach(c => doc.text(c.label, c.x, y, { width: c.w }));
  y += 16;
  doc.moveTo(50, y).lineTo(515, y).strokeColor('#ccc').stroke();
  y += 6;
  doc.fillColor('#000');

  if (!marksRows.rows.length) {
    doc.text('No approved results on file yet.', 50, y);
  } else {
    marksRows.rows.forEach(m => {
      if (y > 720) { doc.addPage(); y = 50; }
      const vals = [m.term_name, m.subject_name, m.assessment_name, `${m.marks_obtained}/${m.max_marks} (${m.percentage}%)`, m.grade || '-'];
      cols.forEach((c, i) => doc.text(String(vals[i]), c.x, y, { width: c.w }));
      y += 16;
    });
  }
  const scale = await getGradingScale();
  if (y > 700) { doc.addPage(); y = 50; }
  doc.fontSize(8).fillColor('#555').text(`Grading key (points): ${scaleLegend(scale)}`, 50, y + 14, { width: 465 });
  doc.end();
});

// Whole-class results for a term, built from approved marks only. Used by the on-screen preview,
// the PDF and the Excel download so all three always agree.
async function assertCanViewClassResults(user, classId) {
  if (!isSchoolWide(user.role)) await assertTeacherAssignedToClass(user.id, classId);
}

const getClassResults = asyncHandler(async (req, res) => {
  await assertCanViewClassResults(req.user, req.params.id);
  const r = await loadClassResults(req.params.id, req.query.termId);
  res.json({
    class: r.class, term: r.term, scale: r.scale, subjects: r.subjects, classMeans: r.classMeans, classAverage: r.classAverage,
    learners: r.learners.map(({ detail, ...l }) => l),
  });
});

const getClassResultsXlsx = asyncHandler(async (req, res) => {
  await assertCanViewClassResults(req.user, req.params.id);
  const r = await loadClassResults(req.params.id, req.query.termId);
  await sendWorkbook(res, `${r.class.name}-${r.term.name}-results.xlsx`.replace(/\s+/g, '-'), classWorkbookSheets(r, req.user.full_name || req.user.email, (await getSchoolProfile()).name));
});

const getClassResultsPdf = asyncHandler(async (req, res) => {
  await assertCanViewClassResults(req.user, req.params.id);
  const r = await loadClassResults(req.params.id, req.query.termId);
  const subjects = r.subjects;

  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="class-results-${req.params.id}.pdf"`);
  const school = await getSchoolProfile();
  const doc = new PDFDocument({ margin: 40, layout: 'landscape', size: 'A4' });
  doc.pipe(res);

  doc.fontSize(16).text(school.name, { align: 'center' });
  doc.fontSize(11).fillColor('#555').text(`Class Results - ${r.class.name} - ${r.term.name}`, { align: 'center' });
  doc.moveDown(1.2);
  doc.fillColor('#000');

  // Fixed columns on the right (total points, average, mean grade, position); subjects share the rest.
  const nameW = 150, posW = 28, extraW = 150;
  const colW = subjects.length ? Math.min(78, (760 - nameW - posW - extraW) / subjects.length) : 78;
  const xSubj = (i) => 40 + posW + nameW + i * colW;
  const xExtra = 40 + posW + nameW + subjects.length * colW;

  let y = doc.y;
  const header = () => {
    doc.fontSize(8).fillColor('#1F4D3A');
    doc.text('Pos', 40, y, { width: posW });
    doc.text('Learner', 40 + posW, y, { width: nameW });
    subjects.forEach((s, i) => doc.text(s.name, xSubj(i), y, { width: colW - 2 }));
    doc.text('Points', xExtra, y, { width: 38 }); doc.text('Avg %', xExtra + 40, y, { width: 40 });
    doc.text('Mean', xExtra + 82, y, { width: 34 });
    y += 16;
    doc.moveTo(40, y).lineTo(xExtra + 120, y).strokeColor('#ccc').stroke();
    y += 6;
    doc.fillColor('#000');
  };
  header();

  if (!r.learners.length) doc.text('No active learners in this class.', 40, y);
  else if (!subjects.length) doc.text('No approved results for this term yet.', 40, y);
  else {
    r.learners.forEach(l => {
      if (y > 500) { doc.addPage({ layout: 'landscape', size: 'A4', margin: 40 }); y = 40; header(); }
      doc.fontSize(8);
      doc.text(l.position != null ? String(l.position) : '-', 40, y, { width: posW });
      doc.text(l.full_name, 40 + posW, y, { width: nameW - 4, height: 11, ellipsis: true });
      subjects.forEach((s, i) => {
        const sc = l.scores[s.id];
        doc.text(sc ? `${sc.pct} ${sc.grade || ''}` : '-', xSubj(i), y, { width: colW - 2 });
      });
      doc.text(l.totalPoints != null ? String(l.totalPoints) : '-', xExtra, y, { width: 38 });
      doc.text(l.averagePct != null ? String(l.averagePct) : '-', xExtra + 40, y, { width: 40 });
      doc.text(l.meanGrade || '-', xExtra + 82, y, { width: 34 });
      y += 14;
    });
    if (y > 520) { doc.addPage({ layout: 'landscape', size: 'A4', margin: 40 }); y = 40; }
    doc.fontSize(8).fillColor('#555').text(`Grading key (points): ${scaleLegend(r.scale)}`, 40, y + 10, { width: 760 });
    doc.text('Subject score = average % over approved assessments this term. Position is by average %.', 40, doc.y + 2, { width: 760 });
  }
  doc.end();
});

module.exports = { getSchoolSummary, getClassPerformanceReport, getStudentResultsPdf, getClassResults, getClassResultsXlsx, getClassResultsPdf };
