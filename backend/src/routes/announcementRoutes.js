const express = require('express');
const router = express.Router();

const announcementController = require('../controllers/announcementController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { announcementSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.use(authenticate);

router.get('/', announcementController.listAnnouncements);
router.post('/', authorize('teacher', 'senior_teacher', ...ADMIN), validate({ body: announcementSchema }), announcementController.createAnnouncement);
router.delete('/:id', authorize(...ADMIN), announcementController.archiveAnnouncement);

module.exports = router;
