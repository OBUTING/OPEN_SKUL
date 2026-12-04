// Thin helpers over write-excel-file so every sheet in the app looks the same: green header row,
// frozen headers, sensible column widths, CBC grade cells colour-coded by performance level.
//
// Text is always written as TEXT cells. A value such as =HYPERLINK(...) typed into a name or
// comment therefore stays inert text in Excel/Sheets — it is never evaluated as a formula.
const writeXlsxModule = require('write-excel-file/node');
const writeXlsx = writeXlsxModule.default || writeXlsxModule;
const { levelOf } = require('../utils/grading');

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_CELL_CHARS = 32000;   // Excel's hard limit is 32,767 characters per cell

const COLOURS = {
  headerBg: '#1F4D3A', headerText: '#FFFFFF',
  EE: '#C8E6C9', ME: '#BBDEFB', AE: '#FFE0B2', BE: '#FFCDD2',   // green / blue / amber / red
  note: '#6B6B6B',
  titleBg: '#E6EFEA', titleText: '#1F4D3A',   // the bold centred heading above a table
};

function cleanText(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  return s.length > MAX_CELL_CHARS ? s.slice(0, MAX_CELL_CHARS) : s;
}

const head = (text) => ({ value: String(text), fontWeight: 'bold', backgroundColor: COLOURS.headerBg, textColor: COLOURS.headerText, wrap: true, alignVertical: 'center' });
const text = (v, extra = {}) => { const s = cleanText(v); return s === null ? null : { value: s, ...extra }; };
const num = (v, format, extra = {}) => {
  if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return null;
  return { value: Number(v), type: Number, ...(format ? { format } : {}), ...extra };
};
const gradeCell = (grade, extra = {}) => {
  if (!grade) return null;
  const level = levelOf(grade);
  return { value: String(grade), fontWeight: 'bold', align: 'center', ...(level ? { backgroundColor: COLOURS[level] } : {}), ...extra };
};

// A heading across the whole width of a table: ONE merged cell, bold and centred (for example
// "Grade 5 Green — 2026 Term 2"). The cells it covers are left empty, as the Excel library expects.
const titleRow = (title, columnCount) => [
  { value: cleanText(title) || '', columnSpan: Math.max(columnCount, 1), fontWeight: 'bold', fontSize: 14, align: 'center', alignVertical: 'center',
    backgroundColor: COLOURS.titleBg, textColor: COLOURS.titleText },
  ...Array(Math.max(columnCount - 1, 0)).fill(null),
];

// Column types for table(): how a raw value becomes a cell.
const CELL_MAKERS = {
  text: (v) => text(v),
  int: (v) => num(v, '0'),
  number: (v) => num(v, '0.##'),
  pct: (v) => num(v, '0.0'),
  money: (v) => num(v, '#,##0.00'),
  grade: (v) => gradeCell(v),
};

const dataRow = (columns, r) => columns.map(c => (CELL_MAKERS[c.type || 'text'])(r[c.key]));

// columns: [{ header, key, width, type }]   rows: array of plain objects
// options.title: a bold, centred, merged heading above the column headers (for example the class and term)
function table(sheetName, columns, rows, options = {}) {
  const data = [];
  if (options.title) data.push(titleRow(options.title, columns.length));
  data.push(columns.map(c => head(c.header)));
  for (const r of rows) data.push(dataRow(columns, r));
  return {
    sheet: sheetName,
    data,
    columns: columns.map(c => ({ width: c.width || 16 })),
    stickyRowsCount: options.title ? 2 : 1,
    stickyColumnsCount: options.stickyColumns || 0,
    rowCount: rows.length,
  };
}

// Rows that belong under different headings (for example one block per class and term). Each group is
// [{ title, rows }]: a bold, centred, merged heading, the column headers, then that group's rows. A single
// group freezes its heading and headers while scrolling; with several groups nothing is frozen at the top,
// because a frozen heading would name the wrong group once you scroll into the next one.
function groupedTable(sheetName, columns, groups, options = {}) {
  if (!groups.length) return table(sheetName, columns, [], options);
  const data = [];
  let rowCount = 0;
  groups.forEach((g, i) => {
    if (i > 0) data.push([null]);
    data.push(titleRow(g.title, columns.length));
    data.push(columns.map(c => head(c.header)));
    for (const r of g.rows) data.push(dataRow(columns, r));
    rowCount += g.rows.length;
  });
  return {
    sheet: sheetName,
    data,
    columns: columns.map(c => ({ width: c.width || 16 })),
    stickyRowsCount: groups.length === 1 ? 2 : 0,
    stickyColumnsCount: options.stickyColumns || 0,
    rowCount,
  };
}

// Excel sheet names: max 31 chars, none of  [ ] : * ? / \  and unique within the workbook.
function safeSheetName(name, used) {
  let base = String(name).replace(/[\[\]:*?\/\\]/g, '-').trim().slice(0, 31) || 'Sheet';
  let candidate = base, n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n++})`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

async function sendWorkbook(res, filename, sheets) {
  const used = new Set();
  // Landscape by default: result sheets are wide (a column pair per subject) and get printed.
  const prepared = sheets.map(({ rowCount, ...s }) => ({ orientation: 'landscape', ...s, sheet: safeSheetName(s.sheet, used) }));
  const buffer = await writeXlsx(prepared).toBuffer();
  const asciiName = String(filename).replace(/[^A-Za-z0-9._-]+/g, '-');
  res.set('Content-Type', XLSX_MIME);
  res.set('Content-Disposition', `attachment; filename="${asciiName}"`);
  res.set('Cache-Control', 'no-store');   // personal data: never let a proxy or browser keep a copy
  res.send(buffer);
}

module.exports = { XLSX_MIME, COLOURS, head, text, num, gradeCell, titleRow, table, groupedTable, safeSheetName, sendWorkbook };
