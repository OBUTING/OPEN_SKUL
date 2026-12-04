const fs = require('fs');
const path = require('path');
const {
  calcPercentage, calcGrade, calcPoints, calcAverage, levelOf, validateScale,
  CBC_GRADING_SCALE, DEFAULT_GRADING_SCALE_PLACEHOLDER,
} = require('../src/utils/grading');

describe('calcPercentage', () => {
  test('computes a simple percentage', () => {
    expect(calcPercentage(78, 100)).toBe(78);
  });
  test('rounds to 2 decimal places', () => {
    expect(calcPercentage(71, 90)).toBe(78.89);
  });
  test('throws when maxMarks is zero', () => {
    expect(() => calcPercentage(10, 0)).toThrow();
  });
});

describe('CBC 8-level scale (EE1-BE2)', () => {
  const g = (p) => calcGrade(p, CBC_GRADING_SCALE);

  test('has the eight KNEC levels, best to worst, with points 8..1', () => {
    expect(CBC_GRADING_SCALE.map(b => b.grade)).toEqual(['EE1', 'EE2', 'ME1', 'ME2', 'AE1', 'AE2', 'BE1', 'BE2']);
    expect(CBC_GRADING_SCALE.map(b => b.points)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
    expect(DEFAULT_GRADING_SCALE_PLACEHOLDER).toBe(CBC_GRADING_SCALE);
  });
  test('maps whole-number percentages at every band edge', () => {
    expect([100, 90, 89, 75, 74, 58, 57, 41, 40, 31, 30, 21, 20, 11, 10, 1, 0].map(g))
      .toEqual(['EE1', 'EE1', 'EE2', 'EE2', 'ME1', 'ME1', 'ME2', 'ME2', 'AE1', 'AE1', 'AE2', 'AE2', 'BE1', 'BE1', 'BE2', 'BE2', 'BE2']);
  });
  test('gives decimal percentages a grade too (89.5 sits between the 89 and 90 edges)', () => {
    expect(g(89.5)).toBe('EE2');
    expect(g(74.99)).toBe('ME1');
    expect(g(57.5)).toBe('ME2');
    expect(g(40.01)).toBe('AE1');
    expect(g(10.5)).toBe('BE2');
    expect(g(0.4)).toBe('BE2');
  });
  test('points follow the band', () => {
    expect(calcPoints(95, CBC_GRADING_SCALE)).toBe(8);
    expect(calcPoints(60, CBC_GRADING_SCALE)).toBe(6);
    expect(calcPoints(5, CBC_GRADING_SCALE)).toBe(1);
  });
  test('levelOf groups the eight grades into the four CBC performance levels', () => {
    expect(['EE1', 'EE2', 'ME1', 'ME2', 'AE1', 'AE2', 'BE1', 'BE2'].map(levelOf))
      .toEqual(['EE', 'EE', 'ME', 'ME', 'AE', 'AE', 'BE', 'BE']);
    expect(levelOf('A')).toBeNull();
  });
  test('the default scale passes the same validation an admin edit has to pass', () => {
    expect(validateScale(CBC_GRADING_SCALE)).toBeNull();
  });
  test('migration 014 seeds exactly the scale the code uses (they must not drift apart)', () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'database', 'migrations', '014_cbc_grading_scale.sql'), 'utf8');
    const json = /VALUES \('grading_scale', '(\[.*?\])'::jsonb/s.exec(sql);
    expect(json).not.toBeNull();
    expect(JSON.parse(json[1])).toEqual(CBC_GRADING_SCALE);
  });
});

describe('calcGrade with other scales', () => {
  test('respects a custom scale, not just the default', () => {
    const customScale = [{ min: 50, max: 100, grade: 'Pass' }, { min: 0, max: 49, grade: 'Fail' }];
    expect(calcGrade(60, customScale)).toBe('Pass');
    expect(calcGrade(40, customScale)).toBe('Fail');
    expect(calcGrade(49.5, customScale)).toBe('Fail');   // used to match no band and return null
  });
  test('returns null above 100, below 0, for a non-number, and for an empty scale', () => {
    expect(calcGrade(150, CBC_GRADING_SCALE)).toBeNull();
    expect(calcGrade(-1, CBC_GRADING_SCALE)).toBeNull();
    expect(calcGrade('abc', CBC_GRADING_SCALE)).toBeNull();
    expect(calcGrade(50, [])).toBeNull();
  });
});

describe('validateScale', () => {
  test('rejects the problems that would leave marks without a grade or be ambiguous', () => {
    expect(validateScale([{ min: 10, max: 100, grade: 'A' }])).toMatch(/start at 0/);
    expect(validateScale([{ min: 0, max: 90, grade: 'A' }])).toMatch(/end at 100/);
    expect(validateScale([{ min: 0, max: 50, grade: 'A' }, { min: 51, max: 100, grade: 'A' }])).toMatch(/more than once/);
    expect(validateScale([{ min: 0, max: 50, grade: 'A' }, { min: 0, max: 100, grade: 'B' }])).toMatch(/start at 0%/);
    expect(validateScale([{ min: 60, max: 40, grade: 'A' }, { min: 0, max: 100, grade: 'B' }])).toMatch(/min greater than max/);
  });
});

describe('calcAverage', () => {
  test('averages a list of values', () => {
    expect(calcAverage([70, 80, 90])).toBe(80);
  });
  test('returns null for an empty list', () => {
    expect(calcAverage([])).toBeNull();
  });
});
