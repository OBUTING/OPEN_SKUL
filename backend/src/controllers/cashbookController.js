// Other income, the opening balance, and the cash book (every payment into and out of the school's account).
const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { getSchoolProfile, fileSlug } = require('../services/schoolProfile');
const { todayAtSchool } = require('../services/feeStanding');
const { sendWorkbook, table } = require('../services/xlsx');
const cashbook = require('../services/cashbook');

// ---- Other income -------------------------------------------------------------------------------
const createIncome = asyncHandler(async (req, res) => {
  const { category, description, amount, receivedOn, method, reference, receivedFrom, termId } = req.body;
  const date = receivedOn || todayAtSchool();
  const term = termId || await cashbook.termForDate({ query }, date);
  const { rows } = await query(
    `INSERT INTO other_income (category, description, amount, received_on, method, reference, received_from, term_id, recorded_by)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9) RETURNING *`,
    [category, description || null, amount, date, method, reference || null, receivedFrom || null, term, req.user.id]);
  await logAction(req, { action: 'income.create', entityType: 'income', entityId: rows[0].id, details: { category, amount, method } });
  res.status(201).json({ income: rows[0] });
});

const listIncome = asyncHandler(async (req, res) => {
  const { termId } = req.query;
  const params = [];
  let where = '';
  if (termId) { params.push(Number(termId)); where = 'WHERE i.term_id = $1'; }
  const { rows } = await query(
    `SELECT i.*, u.full_name AS recorded_by_name FROM other_income i JOIN users u ON u.id = i.recorded_by
     ${where} ORDER BY i.received_on DESC, i.created_at DESC LIMIT 500`, params);
  res.json({ income: rows, categories: cashbook.INCOME_CATEGORIES });
});

// ---- Opening balance ----------------------------------------------------------------------------
const getOpeningBalance = asyncHandler(async (req, res) => {
  res.json({ opening: await cashbook.getOpening() });
});

const setOpeningBalance = asyncHandler(async (req, res) => {
  const { amount, asOf, note } = req.body;
  await cashbook.setOpening({ query }, { amount, asOf, note, userId: req.user.id });
  await logAction(req, { action: 'opening_balance.set', entityType: 'school_settings', entityId: 'opening_balance', details: { amount, asOf } });
  res.json({ opening: await cashbook.getOpening() });
});

const clearOpeningBalance = asyncHandler(async (req, res) => {
  await cashbook.clearOpening({ query });
  await logAction(req, { action: 'opening_balance.clear', entityType: 'school_settings', entityId: 'opening_balance' });
  res.json({ opening: await cashbook.getOpening() });
});

// ---- The cash book ------------------------------------------------------------------------------
const toEntry = (r) => ({
  kind: r.kind, id: r.id, date: r.date, direction: r.direction, amount: r.amount,
  method: r.method, reference: r.reference, party: r.party, category: r.category, description: r.description,
  recordedBy: r.recorded_by_name, balance: r.balance, beforeOpening: r.before_opening,
});

const getCashBook = asyncHandler(async (req, res) => {
  const filters = cashbook.parseFilters(req.query);
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 50, 1), 200);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const opening = await cashbook.getOpening();
  const [rows, totals, balance] = await Promise.all([
    cashbook.queryLedger({ query }, opening, filters, { limit: pageSize, offset: (page - 1) * pageSize }),
    cashbook.ledgerTotals({ query }, opening, filters),
    cashbook.balanceNow({ query }, opening, todayAtSchool()),
  ]);
  res.json({
    entries: rows.map(toEntry),
    page, pageSize, totalEntries: rows.length ? rows[0].total_rows : 0,
    totals, balanceNow: balance, opening, filters, incomeCategories: cashbook.INCOME_CATEGORIES,
  });
});

const KIND_LABEL = { fee: 'School fees', income: 'Other income', expense: 'Expense' };

// The same book as an Excel file, for the auditors, the board or the Ministry. Every row that matches the
// filters (up to 20,000), oldest first, so the balance column reads down the page.
const exportCashBook = asyncHandler(async (req, res) => {
  const filters = cashbook.parseFilters(req.query);
  const opening = await cashbook.getOpening();
  const [rows, totals, balance, school] = await Promise.all([
    cashbook.queryLedger({ query }, opening, filters, { limit: 20000, newestFirst: false }),
    cashbook.ledgerTotals({ query }, opening, filters),
    cashbook.balanceNow({ query }, opening, todayAtSchool()),
    getSchoolProfile(),
  ]);
  const book = table('Cash book', [
    { header: 'Date', key: 'date', width: 12 }, { header: 'Type', key: 'type', width: 14 }, { header: 'Category', key: 'category', width: 24 },
    { header: 'Received from / paid to', key: 'party', width: 26 }, { header: 'Details', key: 'description', width: 36 },
    { header: 'Paid by', key: 'method', width: 10 }, { header: 'Reference', key: 'reference', width: 20 },
    { header: 'Money in', key: 'in', type: 'money', width: 14 }, { header: 'Money out', key: 'out', type: 'money', width: 14 },
    { header: 'Balance', key: 'balance', type: 'money', width: 14 }, { header: 'Recorded by', key: 'by', width: 20 },
  ], rows.map((r) => ({
    date: r.date, type: KIND_LABEL[r.kind], category: r.category, party: r.party,
    description: r.before_opening ? `${r.description || ''} (before the opening balance date)`.trim() : r.description,
    method: r.method, reference: r.reference,
    in: r.direction === 'in' ? r.amount : null, out: r.direction === 'out' ? r.amount : null, balance: r.balance, by: r.recorded_by_name,
  })), { stickyColumns: 1 });

  const f = [filters.from && `from ${filters.from}`, filters.to && `to ${filters.to}`, filters.direction && `money ${filters.direction} only`,
    filters.kind && `type: ${KIND_LABEL[filters.kind]}`, filters.method && `paid by ${filters.method}`, filters.category && `category: ${filters.category}`,
    filters.q && `search: "${filters.q}"`].filter(Boolean).join(', ') || 'none (everything)';
  const summary = table('Summary', [{ header: 'Item', key: 'item', width: 34 }, { header: 'Value', key: 'value', width: 40 }], [
    { item: 'School', value: school.name },
    { item: 'Cash book as at', value: todayAtSchool() },
    { item: 'Filters', value: f },
    { item: 'Entries listed', value: String(totals.count) },
    { item: 'Money in (listed)', value: totals.moneyIn.toFixed(2) },
    { item: 'Money out (listed)', value: totals.moneyOut.toFixed(2) },
    { item: 'Net (listed)', value: totals.net.toFixed(2) },
    { item: 'Opening balance', value: opening.set ? `${opening.amount.toFixed(2)} as at ${opening.asOf}` : 'not set (counting from the first entry)' },
    { item: 'Balance in the account today', value: balance.toFixed(2) },
    { item: 'Exported by', value: req.user.full_name || req.user.email },
  ]);
  await logAction(req, { action: 'cashbook.export', entityType: 'cashbook', entityId: 'export', details: { filters, rows: rows.length } });
  await sendWorkbook(res, `${fileSlug(school.shortName)}-Cash-Book-${todayAtSchool()}.xlsx`, [book, summary]);
});

module.exports = { createIncome, listIncome, getOpeningBalance, setOpeningBalance, clearOpeningBalance, getCashBook, exportCashBook };
