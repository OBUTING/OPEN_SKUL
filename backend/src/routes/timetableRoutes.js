const express = require('express');
const router = express.Router();

const timetableController = require('../controllers/timetableController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { createTimetableSlotSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
// Deliberately narrower than ADMIN: the head teacher/deputy can still SEE the school timetable
// (below), but building and maintaining it is the senior teacher's job, not school leadership's.
// super_admin keeps write access too, as the system-level operator role.
const TIMETABLE_MANAGERS = ['super_admin', 'senior_teacher'];

router.use(authenticate);

router.get('/', authorize(...ADMIN, 'senior_teacher'), timetableController.listAll);
router.post('/', authorize(...TIMETABLE_MANAGERS), validate({ body: createTimetableSlotSchema }), timetableController.createSlot);
router.get('/mine', authorize('teacher', 'senior_teacher', 'head_teacher', 'deputy_head_teacher'), timetableController.listMine);
router.delete('/:id', authorize(...TIMETABLE_MANAGERS), timetableController.deleteSlot);

module.exports = router;
