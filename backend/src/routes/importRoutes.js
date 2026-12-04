const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const importController = require('../controllers/importController');
const { authenticate, authorize } = require('../middleware/auth');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

// Importing learners creates accounts in bulk, so it is admin-only and throttled.
const importLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many imports in a short time. Please wait a few minutes.', code: 'RATE_LIMITED' } },
});

// Marks can be imported by teachers too (see services/marksImport.js for exactly who may enter what),
// so a whole staff room checking sheets from the school's one connection needs more headroom.
const marksLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many imports in a short time. Please wait a few minutes.', code: 'RATE_LIMITED' } },
});
const CAN_TEACH = ['teacher', 'senior_teacher', ...ADMIN];

router.use(authenticate);

// Learners: admin only.
router.get('/students/template', authorize(...ADMIN), importController.studentTemplate);
router.post('/students/preview', authorize(...ADMIN), importLimiter, importController.previewStudents);
router.post('/students', authorize(...ADMIN), importLimiter, importController.importStudents);

// Marks: admins (any class), class teachers (own class), subject teachers (their subjects).
router.get('/marks/template', authorize(...CAN_TEACH), importController.marksTemplate);
router.post('/marks/preview', authorize(...CAN_TEACH), marksLimiter, importController.previewMarks);
router.post('/marks', authorize(...CAN_TEACH), marksLimiter, importController.importMarks);

module.exports = router;
