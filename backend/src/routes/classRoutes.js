const express = require('express');
const router = express.Router();
const classController = require('../controllers/classController');
const { authenticate, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { createClassSchema, assignTeacherSchema, setClassTeacherSchema, createSubjectSchema } = require('../validators/schemas');

const ADMIN = ['super_admin', 'head_teacher', 'deputy_head_teacher'];
const TEACHING = ['teacher', 'senior_teacher', 'head_teacher', 'deputy_head_teacher'];
// Who decides what:
//   class teacher    -> the head teacher / deputy / super admin (ADMIN)
//   subject teachers -> the senior teacher. The head teacher and deputy can also do it, so the school is never stuck if
//                       there is no senior teacher, but a senior teacher can never choose a class teacher.
const ASSIGN_SUBJECT_TEACHERS = [...ADMIN, 'senior_teacher'];

router.get('/', authenticate, classController.listClasses);
router.post('/', authenticate, authorize(...ADMIN), validate({ body: createClassSchema }), classController.createClass);
router.patch('/:id/class-teacher', authenticate, authorize(...ADMIN), validate({ body: setClassTeacherSchema }), classController.setClassTeacher);
router.delete('/:id/class-teacher', authenticate, authorize(...ADMIN), classController.clearClassTeacher);
router.get('/mine', authenticate, authorize(...TEACHING), classController.myClasses);

router.get('/subjects', authenticate, classController.listSubjects);
router.post('/subjects', authenticate, authorize(...ADMIN), validate({ body: createSubjectSchema }), classController.createSubject);

router.post('/assign-teacher', authenticate, authorize(...ASSIGN_SUBJECT_TEACHERS), validate({ body: assignTeacherSchema }), classController.assignTeacher);
router.patch('/assign-teacher/:id', authenticate, authorize(...ASSIGN_SUBJECT_TEACHERS), validate({ body: setClassTeacherSchema }), classController.changeAssignment);
router.delete('/assign-teacher/:id', authenticate, authorize(...ASSIGN_SUBJECT_TEACHERS), classController.removeAssignment);
router.get('/assignments', authenticate, authorize(...ASSIGN_SUBJECT_TEACHERS), classController.listAllAssignments);
router.get('/teachers', authenticate, authorize(...ASSIGN_SUBJECT_TEACHERS), classController.listTeachersForAssignment);
router.get('/teachers/:teacherId/assignments', authenticate, classController.teacherAssignments);

// Class teacher (own class only — enforced in the controller), admin, and finance.
const ROSTER = [...ADMIN, 'finance_office_staff', 'teacher', 'senior_teacher'];
router.get('/:id/roster', authenticate, authorize(...ROSTER), classController.classRoster);
router.get('/:id/roster/export', authenticate, authorize(...ROSTER), classController.exportClassRoster);

module.exports = router;
