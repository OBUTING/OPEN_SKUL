const express = require('express');
const router = express.Router();
const publicController = require('../controllers/publicController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { updateEnquiryStatusSchema, updateContactStatusSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.use(authenticate, authorize(...ADMIN));
router.get('/admissions', publicController.listAdmissionEnquiries);
router.patch('/admissions/:id', validate({ body: updateEnquiryStatusSchema }), publicController.updateAdmissionEnquiryStatus);
router.get('/contact', publicController.listContactMessages);
router.patch('/contact/:id', validate({ body: updateContactStatusSchema }), publicController.updateContactMessageStatus);

module.exports = router;
