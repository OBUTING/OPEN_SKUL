// Result sheets carry the class and term in a bold, centred heading made of ONE merged cell across the table,
// above the column headers: "Grade 5 Green — 2026 Term 2". Checked on the sheet data the Excel library receives.
require('dotenv').config();
const { pool } = require('../src/config/db');
const { titleRow, table, groupedTable } = require('../src/services/xlsx');
const { buildWorkbookSheets } = require('../src/services/exportData');
const { loadClassResults } = require('../src/services/results');
const { getGradingScale } = require('../src/services/gradingScale');
const { classWorkbookSheets, classResultsSheet, classTermHeading } = require('../src/services/resultsSheets');

const cols = [{ header: 'Learner', key: 'n', width: 24 }, { header: 'Adm No', key: 'a' }, { header: 'Marks', key: 'm', type: 'number' }];
const isHeading = (row, text, width) => {
  const c = row[0];
  return c.value === text && c.columnSpan === width && c.fontWeight === 'bold' && c.align === 'center'
    && row.length === width && row.slice(1).every((x) => x === null);   // the merged cells are left empty
};

describe('the heading building block', () => {
  test('one merged, bold, centred cell across the whole width', () => {
    const row = titleRow('Grade 5 Green — 2026 Term 2', 4);
    expect(isHeading(row, 'Grade 5 Green — 2026 Term 2', 4)).toBe(true);
    expect(titleRow('X', 1)).toHaveLength(1);
  });

  test('a table with a title has the heading above the column headers, and freezes both', () => {
    const t = table('Sheet', cols, [{ n: 'A', a: '1', m: 5 }], { title: 'Grade 5 Green — 2026 Term 2' });
    expect(isHeading(t.data[0], 'Grade 5 Green — 2026 Term 2', 3)).toBe(true);
    expect(t.data[1].map((c) => c.value)).toEqual(['Learner', 'Adm No', 'Marks']);
    expect(t.data[2][0].value).toBe('A');
    expect(t.stickyRowsCount).toBe(2);
    expect(t.rowCount).toBe(1);
    expect(table('Sheet', cols, []).stickyRowsCount).toBe(1); // no title: as before
  });

  test('blocks for several classes and terms each get their own heading and column headers', () => {
    const t = groupedTable('All Marks', cols, [
      { title: 'Grade 5 Green — 2026 Term 2', rows: [{ n: 'A', a: '1', m: 1 }, { n: 'B', a: '2', m: 2 }] },
      { title: 'Grade 6 Blue — 2026 Term 2', rows: [{ n: 'C', a: '3', m: 3 }] },
    ], { stickyColumns: 1 });
    expect(t.data.map((r) => (r[0] ? r[0].value : null))).toEqual([
      'Grade 5 Green — 2026 Term 2', 'Learner', 'A', 'B', null, 'Grade 6 Blue — 2026 Term 2', 'Learner', 'C']);
    expect(isHeading(t.data[0], 'Grade 5 Green — 2026 Term 2', 3)).toBe(true);
    expect(isHeading(t.data[5], 'Grade 6 Blue — 2026 Term 2', 3)).toBe(true);
    expect(t.rowCount).toBe(3);
    expect(t.stickyRowsCount).toBe(0);   // a frozen heading would name the wrong block further down
    expect(t.stickyColumnsCount).toBe(1);
  });

  test('a single block freezes its heading and column headers', () => {
    const t = groupedTable('All Marks', cols, [{ title: 'Grade 5 Green — 2026 Term 2', rows: [{ n: 'A', a: '1', m: 1 }] }]);
    expect(t.stickyRowsCount).toBe(2);
    expect(groupedTable('All Marks', cols, []).data).toHaveLength(1); // nothing to show: just the column headers
  });
});

describe('the result sheets', () => {
  let termId;
  beforeAll(async () => { termId = (await pool.query('SELECT id FROM terms WHERE is_current = true LIMIT 1')).rows[0].id; });
  afterAll(async () => { await pool.end(); });

  test('"All Marks" says the class and term once in a heading, instead of in every row', async () => {
    const { sheets } = await buildWorkbookSheets({ sections: ['marks'], termId, generatedBy: 'test' });
    const sheet = sheets.find((s) => s.sheet === 'All Marks');
    expect(sheet.rowCount).toBeGreaterThan(0);
    const heading = sheet.data[0][0];
    expect(heading).toMatchObject({ fontWeight: 'bold', align: 'center', columnSpan: 12 });
    expect(heading.value).toMatch(/^.+ — .+ Term \d$/);               // "Grade 5 Green — 2026 Term 2"
    const headers = sheet.data[1].map((c) => c.value);
    expect(headers).toEqual(expect.arrayContaining(['Learner', 'Adm No', 'Subject', 'Marks', 'Teacher Comment']));
    expect(headers).not.toContain('Class');                            // they are in the heading now
    expect(headers).not.toContain('Term');
    expect(sheet.data[0]).toHaveLength(headers.length);                // the heading spans exactly the table's width
    const blocks = sheet.data.filter((r) => r[0] && r[0].columnSpan);  // one heading per class and term in the sheet
    expect(blocks.length).toBeGreaterThanOrEqual(1);
  });

  test('each class\'s "Results" sheet and the class workbook open with the same heading', async () => {
    const { sheets } = await buildWorkbookSheets({ sections: ['results'], termId, generatedBy: 'test' });
    const classSheets = sheets.filter((s) => s.sheet.startsWith('Results - '));
    expect(classSheets.length).toBeGreaterThan(0);
    for (const s of classSheets) {
      const className = s.sheet.replace('Results - ', '');
      expect(s.data[0][0].value.startsWith(`${className} — `)).toBe(true);
      expect(s.data[0][0]).toMatchObject({ fontWeight: 'bold', align: 'center' });
      expect(s.data[0][0].columnSpan).toBe(s.data[1].length);
      expect(s.stickyRowsCount).toBe(2);
    }
    const classId = (await pool.query(`SELECT id FROM classes WHERE name = 'Grade 5 Green'`)).rows[0].id;
    const r = await loadClassResults(classId, termId, await getGradingScale());
    expect(classTermHeading(r)).toMatch(/^Grade 5 Green — .+ Term \d$/);
    for (const name of ['Class Results', 'Marks Detail']) {
      const sheet = classWorkbookSheets(r, 'test', 'Test School').find((x) => x.sheet === name);
      expect(sheet.data[0][0].value).toBe(classTermHeading(r));
      expect(sheet.data[0][0]).toMatchObject({ fontWeight: 'bold', align: 'center' });
    }
    expect(classResultsSheet(r).data[0][0].columnSpan).toBe(classResultsSheet(r).data[1].length);
  });
});
