const express = require('express');
const router = express.Router();
const parentController = require('../controllers/parentController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { linkParentSchema, registerParentSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.use(authenticate);
router.post('/register', authorize('teacher', 'senior_teacher', ...ADMIN), validate({ body: registerParentSchema }), parentController.registerParentForStudent);
router.post('/:parentId/reset-password', authorize('teacher', 'senior_teacher', ...ADMIN), parentController.resetParentPassword);
router.post('/link', authorize(...ADMIN), validate({ body: linkParentSchema }), parentController.linkParentToStudent);
router.delete('/:parentId/students/:studentId', authorize(...ADMIN), parentController.unlinkParentFromStudent);
router.get('/:parentId/children', authorize(...ADMIN), parentController.listChildrenForParent);

module.exports = router;
