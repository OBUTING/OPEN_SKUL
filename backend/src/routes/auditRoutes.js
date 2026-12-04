const express = require('express');
const router = express.Router();

const auditController = require('../controllers/auditController');
const { authenticate, authorize } = require('../middleware/auth');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];

router.get('/', authenticate, authorize(...ADMIN), auditController.listAuditLogs);

module.exports = router;
