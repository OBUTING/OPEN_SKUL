const express = require('express');
const router = express.Router();

const attendanceController = require('../controllers/attendanceController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { markAttendanceSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.use(authenticate);

router.post('/', authorize('teacher', 'senior_teacher', ...ADMIN), validate({ body: markAttendanceSchema }), attendanceController.markAttendance);
router.get('/class/:classId/date/:date', authorize('teacher', 'senior_teacher', ...ADMIN), attendanceController.getClassAttendanceForDate);

router.get('/class/:classId/date/:date/export', authorize('teacher', 'senior_teacher', ...ADMIN), attendanceController.exportClassAttendanceForDate);

module.exports = router;
