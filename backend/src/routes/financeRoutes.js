const express = require('express');
const router = express.Router();

const financeController = require('../controllers/financeController');
const cashbookController = require('../controllers/cashbookController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { createExpenseSchema, createIncomeSchema, openingBalanceSchema, feeScheduleSchema, feeReminderSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
const FINANCE = ['finance_office_staff', ...ADMIN];

router.use(authenticate, authorize(...FINANCE));

router.get('/summary', financeController.getFinanceSummary);
router.get('/dashboard', financeController.getFinanceDashboard);
router.put('/schedule', validate({ body: feeScheduleSchema }), financeController.setFeeSchedule);
router.post('/reminders', validate({ body: feeReminderSchema }), financeController.sendFeeReminder);
router.get('/expenses', financeController.listExpenses);
router.post('/expenses', validate({ body: createExpenseSchema }), financeController.createExpense);

// Money in that is not school fees, the opening balance, and the cash book: every payment into and out of the
// school's account, with a running balance.
router.get('/income', cashbookController.listIncome);
router.post('/income', validate({ body: createIncomeSchema }), cashbookController.createIncome);
router.get('/opening-balance', cashbookController.getOpeningBalance);
router.put('/opening-balance', validate({ body: openingBalanceSchema }), cashbookController.setOpeningBalance);
router.delete('/opening-balance', cashbookController.clearOpeningBalance);
router.get('/cashbook', cashbookController.getCashBook);
router.get('/cashbook/export', cashbookController.exportCashBook);

module.exports = router;
