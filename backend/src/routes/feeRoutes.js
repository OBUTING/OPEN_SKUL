const express = require('express');
const router = express.Router();

const feeController = require('../controllers/feeController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { feeStructureSchema, feePaymentSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
const FINANCE = ['finance_office_staff', ...ADMIN];

router.use(authenticate);

router.get('/structures', feeController.listFeeStructures);
router.post('/structures', authorize(...ADMIN), validate({ body: feeStructureSchema }), feeController.createFeeStructure);

router.post('/payments', authorize(...FINANCE), validate({ body: feePaymentSchema }), feeController.recordPayment);

router.get('/classes/:classId/summary', authorize(...FINANCE), feeController.getClassFeeSummary);

module.exports = router;
