const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { logAction } = require('../middleware/audit');
const { catalog, buildWorkbookSheets, DATASETS } = require('../services/exportData');
const { sendWorkbook } = require('../services/xlsx');
const { getSchoolProfile, fileSlug } = require('../services/schoolProfile');

// What an admin can choose to download — the dashboard builds its checklist from this, so a new
// dataset added in services/exportData.js shows up without touching the frontend.
const getCatalog = asyncHandler(async (req, res) => {
  res.json({ sections: catalog() });
});

// GET /api/exports/workbook?sections=learners,parents,results&termId=3
//   sections: comma-separated dataset keys, or "all"
//   termId:   a term id, or "all" / omitted for every term (only matters for term-based datasets)
const downloadWorkbook = asyncHandler(async (req, res) => {
  const raw = String(req.query.sections || '').trim();
  if (!raw) throw new AppError('Choose at least one section to download.', 422, 'NO_SECTIONS');
  const sections = raw === 'all' ? Object.keys(DATASETS) : [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))];

  let termId = null;
  if (req.query.termId && req.query.termId !== 'all') {
    termId = Number(req.query.termId);
    if (!Number.isInteger(termId) || termId <= 0) throw new AppError('termId must be a term id or "all".', 422, 'INVALID_TERM');
  }

  // "Download everything" with a single term chosen can't produce class sheets for all terms, but
  // with "all terms" the class result sheets (which need one term) are skipped rather than failing.
  let effective = sections;
  const skipped = [];
  if (raw === 'all' && !termId) { effective = sections.filter(s => s !== 'results'); skipped.push('results'); }

  const built = await buildWorkbookSheets({ sections: effective, termId, generatedBy: req.user.full_name || req.user.email });
  if (skipped.length) {
    const note = built.sheets[0].data;
    note.push([{ value: 'Class result sheets are skipped when "all terms" is chosen — pick one term to include them.', textColor: '#6B6B6B' }, null]);
  }

  const totalRows = built.rows.reduce((a, [, c]) => a + parseInt(c, 10), 0);
  await logAction(req, { action: 'export.workbook', entityType: 'export', entityId: 'workbook',
    details: { sections: built.sections, term: built.termName, sheets: built.rows.length, rows: totalRows } });

  const date = new Date().toISOString().slice(0, 10);
  const label = raw === 'all' ? 'School-Data' : built.sections.length === 1 ? DATASETS[built.sections[0]].title.replace(/[^A-Za-z0-9]+/g, '-') : 'School-Export';
  const school = await getSchoolProfile();
  await sendWorkbook(res, `${fileSlug(school.shortName)}-${label}-${date}.xlsx`, built.sheets);
});

module.exports = { getCatalog, downloadWorkbook };
