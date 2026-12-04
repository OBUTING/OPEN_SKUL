const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const exportController = require('../controllers/exportController');
const { authenticate, authorize } = require('../middleware/auth');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

// Whole-school exports are heavy and contain personal data, so they're admin-only and throttled.
const exportLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many exports in a short time. Please wait a few minutes.', code: 'RATE_LIMITED' } },
});

router.use(authenticate, authorize(...ADMIN));
router.get('/catalog', exportController.getCatalog);
router.get('/workbook', exportLimiter, exportController.downloadWorkbook);

module.exports = router;
