const express = require('express');
const router = express.Router();

const settingsController = require('../controllers/settingsController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { gradingScaleSchema, schoolProfileSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.get('/grading-scale', authenticate, settingsController.getGradingScale);
router.put('/grading-scale', authenticate, authorize(...ADMIN), validate({ body: gradingScaleSchema }), settingsController.updateGradingScale);

router.get('/school', authenticate, authorize(...ADMIN), settingsController.getSchool);
router.put('/school', authenticate, authorize(...ADMIN), validate({ body: schoolProfileSchema }), settingsController.updateSchool);

module.exports = router;
