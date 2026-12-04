const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');
const { authenticate, authorize } = require('../middleware/auth');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
const TEACHING = ['teacher', 'senior_teacher'];

router.use(authenticate);
router.get('/summary', authorize(...ADMIN), reportController.getSchoolSummary);
router.get('/class-performance', authorize(...ADMIN), reportController.getClassPerformanceReport);
// Access to a given student/class is enforced in the controller (scope.js), not just by role.
router.get('/students/:id/results.pdf', authorize('parent', ...TEACHING, ...ADMIN), reportController.getStudentResultsPdf);
router.get('/classes/:id/results', authorize(...TEACHING, ...ADMIN), reportController.getClassResults);          // JSON, for the on-screen preview
router.get('/classes/:id/results.xlsx', authorize(...TEACHING, ...ADMIN), reportController.getClassResultsXlsx);  // Excel workbook
router.get('/classes/:id/results.pdf', authorize(...TEACHING, ...ADMIN), reportController.getClassResultsPdf);

module.exports = router;
