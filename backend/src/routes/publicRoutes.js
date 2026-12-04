const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const publicController = require('../controllers/publicController');
const announcementController = require('../controllers/announcementController');
const validate = require('../middleware/validate');
const { admissionEnquirySchema, contactMessageSchema } = require('../validators/schemas');

// Public forms are unauthenticated by nature, so rate-limit them against spam/abuse.
const formLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many submissions from this device. Please try again later.', code: 'RATE_LIMITED' } },
});

router.post('/admissions', formLimiter, validate({ body: admissionEnquirySchema }), publicController.submitAdmissionEnquiry);
router.post('/contact', formLimiter, validate({ body: contactMessageSchema }), publicController.submitContactMessage);
router.get('/school', publicController.getPublicSchool);
router.get('/fee-structure', publicController.getPublicFeeStructure);
router.get('/announcements', announcementController.listPublicAnnouncements);

module.exports = router;
