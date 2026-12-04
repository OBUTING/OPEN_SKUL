const express = require('express');
const router = express.Router();

const assessmentController = require('../controllers/assessmentController');
const markController = require('../controllers/markController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { createAssessmentSchema, bulkMarksSchema, reviewAssessmentSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
const CAN_TEACH = ['teacher', 'senior_teacher', ...ADMIN];

router.use(authenticate);

router.get('/', assessmentController.listAssessments);
router.post('/', authorize(...CAN_TEACH), validate({ body: createAssessmentSchema }), assessmentController.createAssessment);
router.get('/:id', assessmentController.getAssessment);

router.get('/:id/marks', authorize(...CAN_TEACH), markController.getMarksForAssessment);
router.post('/:id/marks', authorize(...CAN_TEACH), validate({ body: bulkMarksSchema }), markController.enterMarks);

router.post('/:id/submit', authorize(...CAN_TEACH), assessmentController.submitAssessment);
router.post('/:id/approve', authorize(...ADMIN), validate({ body: reviewAssessmentSchema }), assessmentController.approveAssessment);
router.post('/:id/reject', authorize(...ADMIN), validate({ body: reviewAssessmentSchema }), assessmentController.rejectAssessment);

module.exports = router;
