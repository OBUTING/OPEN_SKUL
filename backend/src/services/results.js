// One place that turns approved marks into a class result sheet, so the on-screen preview, the
// PDF, the class teacher's Excel file and the admin's school-wide workbook can never disagree.
const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const { calcGrade, calcPoints, calcAverage } = require('../utils/grading');
const { getGradingScale } = require('./gradingScale');

function parseTermId(termId) {
  const n = Number(termId);
  if (!termId || !Number.isInteger(n) || n <= 0) throw new AppError('termId query parameter is required.', 422, 'MISSING_TERM');
  return n;
}

// Only APPROVED assessments count — the same gate parents and PDFs already use, so a sheet can
// never show a mark that is still a draft or was sent back for correction.
async function loadClassResults(classId, termId, scaleOverride) {
  const term = parseTermId(termId);
  const scale = scaleOverride || await getGradingScale();

  const [cls, termRow, learnersR, subjectsR, avgR, detailR] = await Promise.all([
    query(`SELECT c.id, c.name, u.full_name AS class_teacher_name
           FROM classes c LEFT JOIN users u ON u.id = c.class_teacher_id WHERE c.id = $1`, [classId]),
    query(`SELECT t.id, ay.name || ' ' || t.name AS name FROM terms t
           JOIN academic_years ay ON ay.id = t.academic_year_id WHERE t.id = $1`, [term]),
    query(`SELECT id, full_name, admission_number FROM students
           WHERE class_id = $1 AND status = 'active' ORDER BY full_name`, [classId]),
    query(`SELECT DISTINCT sub.id, sub.name FROM assessments a JOIN subjects sub ON sub.id = a.subject_id
           WHERE a.class_id = $1 AND a.term_id = $2 AND a.status = 'approved' ORDER BY sub.name`, [classId, term]),
    query(`SELECT m.student_id, a.subject_id, ROUND(AVG(m.percentage), 2)::float AS avg_pct
           FROM marks m JOIN assessments a ON a.id = m.assessment_id
           WHERE a.class_id = $1 AND a.term_id = $2 AND a.status = 'approved'
           GROUP BY m.student_id, a.subject_id`, [classId, term]),
    query(`SELECT m.student_id, sub.name AS subject, a.name AS assessment, m.marks_obtained::float AS marks,
                  a.max_marks::float AS out_of, m.percentage::float AS pct, m.grade, m.teacher_comment AS comment
           FROM marks m JOIN assessments a ON a.id = m.assessment_id JOIN subjects sub ON sub.id = a.subject_id
           WHERE a.class_id = $1 AND a.term_id = $2 AND a.status = 'approved'
           ORDER BY sub.name, a.created_at`, [classId, term]),
  ]);
  if (!cls.rows[0]) throw new AppError('Class not found.', 404, 'NOT_FOUND');
  if (!termRow.rows[0]) throw new AppError('Term not found.', 404, 'NOT_FOUND');

  const subjects = subjectsR.rows;
  const byLearner = new Map(learnersR.rows.map(l => [l.id, { ...l, scores: {}, detail: [] }]));
  avgR.rows.forEach(r => {
    const l = byLearner.get(r.student_id);
    if (l) l.scores[r.subject_id] = { pct: r.avg_pct, grade: calcGrade(r.avg_pct, scale), points: calcPoints(r.avg_pct, scale) };
  });
  detailR.rows.forEach(r => {
    const l = byLearner.get(r.student_id);
    if (l) l.detail.push({ ...r, points: calcPoints(r.pct, scale) });
  });

  const learners = [...byLearner.values()];
  learners.forEach(l => {
    const scored = Object.values(l.scores);
    l.subjectsScored = scored.length;
    l.totalPoints = scored.length ? scored.reduce((a, s) => a + (s.points || 0), 0) : null;
    l.averagePct = scored.length ? calcAverage(scored.map(s => s.pct)) : null;
    l.meanGrade = l.averagePct != null ? calcGrade(l.averagePct, scale) : null;
  });
  // Position by average % (not total points, which would penalise a learner who simply has fewer
  // subjects marked). Equal averages share a position: 1, 2, 2, 4.
  const ranked = learners.filter(l => l.averagePct != null);
  learners.forEach(l => {
    l.position = l.averagePct == null ? null : 1 + ranked.filter(o => o.averagePct > l.averagePct).length;
  });

  const classMeans = {};
  subjects.forEach(s => {
    const pcts = learners.map(l => l.scores[s.id]?.pct).filter(v => v != null);
    const avg = pcts.length ? calcAverage(pcts) : null;
    classMeans[s.id] = avg == null ? null : { pct: avg, grade: calcGrade(avg, scale) };
  });
  const allAvg = ranked.length ? calcAverage(ranked.map(l => l.averagePct)) : null;

  return {
    class: cls.rows[0], term: termRow.rows[0], scale, subjects, learners, classMeans,
    classAverage: allAvg == null ? null : { pct: allAvg, grade: calcGrade(allAvg, scale) },
  };
}

module.exports = { loadClassResults, parseTermId };
