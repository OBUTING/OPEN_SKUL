const express = require('express');
const router = express.Router();

const userController = require('../controllers/userController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { createUserSchema, updateUserSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.use(authenticate, authorize(...ADMIN));

router.get('/', userController.listUsers);

// Deleted users (kept until an administrator deletes them permanently)
router.get('/archive', userController.listDeletedUsers);
router.get('/archive/:id/export', userController.exportDeletedUser);
router.post('/archive/:id/restore', userController.restoreDeletedUser);
router.delete('/archive/:id', userController.purgeDeletedUser);

router.post('/', validate({ body: createUserSchema }), userController.createUser);
router.patch('/:id', validate({ body: updateUserSchema }), userController.updateUser);
router.post('/:id/reset-password', userController.resetPassword);
router.delete('/:id', userController.deleteUser);

module.exports = router;
