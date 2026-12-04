const express = require('express');
const router = express.Router();

const academicController = require('../controllers/academicController');
const { authenticate, authorize } = require('../middleware/auth');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.get('/years', authenticate, academicController.listAcademicYears);
router.post('/years', authenticate, authorize(...ADMIN), academicController.createAcademicYear);
router.get('/terms', authenticate, academicController.listTerms);
router.post('/terms', authenticate, authorize(...ADMIN), academicController.createTerm);
router.get('/terms/current', authenticate, academicController.getCurrentTerm);

module.exports = router;
