const { query } = require('../config/db');
const { calcGrade, CBC_GRADING_SCALE } = require('../utils/grading');

async function getGradingScale(db = { query }) {
  const { rows } = await db.query(`SELECT value FROM school_settings WHERE key = 'grading_scale'`);
  return rows[0] ? rows[0].value : CBC_GRADING_SCALE;
}

// Each mark stores the grade it earned, so when the scale changes every stored grade has to be
// recomputed or old marks would keep showing grades from the previous scale. Returns how many
// marks ended up with a different grade.
async function regradeAllMarks(db, scale) {
  const { rows } = await db.query('SELECT id, percentage, grade FROM marks');
  const changed = rows.filter(r => (calcGrade(Number(r.percentage), scale) || null) !== (r.grade || null));
  const BATCH = 1000;
  for (let i = 0; i < changed.length; i += BATCH) {
    const slice = changed.slice(i, i + BATCH);
    await db.query(
      `UPDATE marks SET grade = v.grade
       FROM (SELECT unnest($1::uuid[]) AS id, unnest($2::text[]) AS grade) v
       WHERE marks.id = v.id`,
      [slice.map(r => r.id), slice.map(r => calcGrade(Number(r.percentage), scale))]
    );
  }
  return changed.length;
}

module.exports = { getGradingScale, regradeAllMarks };
