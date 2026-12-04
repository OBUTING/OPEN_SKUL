const express = require('express');
const router = express.Router();

const studentController = require('../controllers/studentController');
const markController = require('../controllers/markController');
const attendanceController = require('../controllers/attendanceController');
const feeController = require('../controllers/feeController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { createStudentSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.use(authenticate);

router.get('/', studentController.listStudents);
router.get('/my-children', authorize('parent'), studentController.myChildren);
router.post('/', authorize('teacher', 'senior_teacher', ...ADMIN), validate({ body: createStudentSchema }), studentController.createStudent);
router.get('/:id', studentController.getStudent);
router.patch('/:id', authorize(...ADMIN), studentController.updateStudent);

// Nested sub-resources — each handler applies its own ownership/scope check internally.
router.get('/:id/marks', markController.getMarksForStudent);
router.get('/:id/attendance', attendanceController.getStudentAttendanceSummary);
router.get('/:id/fees/balance', feeController.getStudentBalance);

module.exports = router;
