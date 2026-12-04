const express = require('express');
const router = express.Router();
const messageController = require('../controllers/messageController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { sendMessageSchema } = require('../validators/schemas');
const { MESSAGING_ROLES } = require('../services/messaging');

// Staff only: the administration (head teacher, deputy, super admin), the senior teacher and teachers.
router.use(authenticate, authorize(...MESSAGING_ROLES));

router.get('/contacts', messageController.getContacts);
router.get('/unread-count', messageController.getUnreadCount);
router.get('/conversation', messageController.getConversation);
router.post('/threads/:id/read', messageController.markThreadRead);
router.post('/direct/:userId', validate({ body: sendMessageSchema }), messageController.sendDirect);
router.post('/groups/:key', validate({ body: sendMessageSchema }), messageController.postToGroup);

module.exports = router;
