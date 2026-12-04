// The grading scale is configurable by the administrator (README section 5) and stored in
// school_settings (key = 'grading_scale') as JSON. Each band is:
//   { min, max, grade, points, label }   e.g. { min: 90, max: 100, grade: 'EE1', points: 8, label: 'Exceptional' }
// This module only does arithmetic — it never invents or assumes a scale itself.

function calcPercentage(marksObtained, maxMarks) {
  if (maxMarks <= 0) throw new Error('maxMarks must be greater than 0');
  const pct = (Number(marksObtained) / Number(maxMarks)) * 100;
  return Math.round(pct * 100) / 100; // 2 decimal places
}

// A percentage belongs to the band with the highest `min` that it reaches. Percentages carry
// decimals (e.g. 89.5) while band edges are whole numbers (89 / 90), so matching on min..max
// would leave gaps and give such marks no grade at all; matching on `min` alone has no gaps.
// Anything above the scale's top (or below 0) has no grade.
function findBand(percentage, scale) {
  if (!Array.isArray(scale) || scale.length === 0) return null;
  const p = Number(percentage);
  if (Number.isNaN(p) || p < 0 || p > Math.max(...scale.map(b => b.max))) return null;
  let best = null;
  for (const b of scale) {
    if (p >= b.min && (best === null || b.min > best.min)) best = b;
  }
  return best;
}

function calcGrade(percentage, scale) {
  const band = findBand(percentage, scale);
  return band ? band.grade : null;
}

function calcPoints(percentage, scale) {
  const band = findBand(percentage, scale);
  return band && band.points != null ? band.points : null;
}

function calcAverage(values) {
  if (!values.length) return null;
  const sum = values.reduce((a, b) => a + Number(b), 0);
  return Math.round((sum / values.length) * 100) / 100;
}

// Kenya's CBC performance levels: EE = Exceeding, ME = Meeting, AE = Approaching, BE = Below
// Expectations, each split in two (1 = upper, 2 = lower) for the 8-point scale used by KNEC.
const CBC_LEVEL_NAMES = {
  EE: 'Exceeding Expectations',
  ME: 'Meeting Expectations',
  AE: 'Approaching Expectations',
  BE: 'Below Expectations',
};

function levelOf(grade) {
  const m = /^(EE|ME|AE|BE)/.exec(grade || '');
  return m ? m[1] : null;
}

const CBC_GRADING_SCALE = [
  { min: 90, max: 100, grade: 'EE1', points: 8, label: 'Exceptional' },
  { min: 75, max: 89, grade: 'EE2', points: 7, label: 'Very Good' },
  { min: 58, max: 74, grade: 'ME1', points: 6, label: 'Good' },
  { min: 41, max: 57, grade: 'ME2', points: 5, label: 'Fair' },
  { min: 31, max: 40, grade: 'AE1', points: 4, label: 'Needs Improvement' },
  { min: 21, max: 30, grade: 'AE2', points: 3, label: 'Below Average' },
  { min: 11, max: 20, grade: 'BE1', points: 2, label: 'Well Below Average' },
  { min: 0, max: 10, grade: 'BE2', points: 1, label: 'Minimal' },
];
// KNEC's 8-level scale: BE2 is officially 1-10%; it starts at 0 here so a learner who scored
// zero still receives a grade instead of none.

// Kept under its old name so existing imports keep working; it IS the CBC scale now.
const DEFAULT_GRADING_SCALE_PLACEHOLDER = CBC_GRADING_SCALE;

// Used when an admin saves a new scale: returns a human-readable problem, or null if usable.
function validateScale(scale) {
  const grades = new Set();
  const mins = new Set();
  for (const b of scale) {
    if (b.min > b.max) return `Grading band "${b.grade}" has min greater than max.`;
    if (grades.has(b.grade)) return `Grade "${b.grade}" appears more than once.`;
    if (mins.has(b.min)) return `Two bands start at ${b.min}%.`;
    grades.add(b.grade); mins.add(b.min);
  }
  if (Math.min(...scale.map(b => b.min)) !== 0) return 'The lowest band must start at 0%, otherwise low marks would get no grade.';
  if (Math.max(...scale.map(b => b.max)) !== 100) return 'The highest band must end at 100%.';
  return null;
}

module.exports = {
  calcPercentage, calcGrade, calcPoints, findBand, calcAverage, levelOf, validateScale,
  CBC_GRADING_SCALE, CBC_LEVEL_NAMES, DEFAULT_GRADING_SCALE_PLACEHOLDER,
};
