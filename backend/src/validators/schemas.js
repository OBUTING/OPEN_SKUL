const { z } = require('zod');

const uuid = z.string().uuid();

// Who a parent/guardian is to the child. Kept as one list so the forms, the API and the bulk
// importer all agree (a child's guardian is often a grandparent, aunt or uncle).
const RELATIONSHIPS = ['mother', 'father', 'guardian', 'grandmother', 'grandfather', 'aunt', 'uncle', 'sibling', 'other'];

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const createUserSchema = z.object({
  fullName: z.string().min(2).max(150),
  email: z.string().email(),
  phone: z.string().max(30).optional(),
  role: z.enum(['super_admin', 'head_teacher', 'deputy_head_teacher', 'teacher', 'senior_teacher', 'parent', 'finance_office_staff']),
  password: z.string().min(8),
});

const updateUserSchema = z.object({
  fullName: z.string().min(2).max(150).optional(),
  phone: z.string().max(30).optional(),
  isActive: z.boolean().optional(),
});

const createStudentSchema = z.object({
  admissionNumber: z.string().min(1).max(30),
  fullName: z.string().min(2).max(150),
  dateOfBirth: z.string().optional(), // ISO date string, optional per README ("only where necessary")
  birthCertificateNo: z.string().min(1).max(30),
  gender: z.string().max(10).optional(),
  classId: z.number().int().optional(),
  houseTeam: z.string().max(40).optional(),
  // Admin only: the admission application this learner is being admitted from.
  admissionEnquiryId: z.string().uuid().optional(),
});

const linkParentSchema = z.object({
  parentId: uuid,
  studentId: uuid,
  relationship: z.enum(RELATIONSHIPS).default('guardian'),
  isPrimary: z.boolean().default(true),
});

const createClassSchema = z.object({
  name: z.string().min(1).max(60),
  gradeLevel: z.string().min(1).max(20),
  academicYearId: z.number().int(),
  classTeacherId: uuid.optional(),
});

const assignTeacherSchema = z.object({
  teacherId: uuid,
  classId: z.number().int(),
  subjectId: z.number().int(),
});

const setClassTeacherSchema = z.object({
  teacherId: uuid,
});

const createAssessmentSchema = z.object({
  classId: z.number().int(),
  subjectId: z.number().int(),
  termId: z.number().int(),
  name: z.string().min(1).max(100),
  maxMarks: z.number().positive().default(100),
});

const enterMarkSchema = z.object({
  studentId: uuid,
  marksObtained: z.number().min(0),
  teacherComment: z.string().max(1000).optional(),
});

const bulkMarksSchema = z.object({
  marks: z.array(enterMarkSchema).min(1),
});

const reviewAssessmentSchema = z.object({
  comment: z.string().max(1000).optional(),
});

const markAttendanceSchema = z.object({
  classId: z.number().int(),
  date: z.string(), // ISO date
  records: z.array(z.object({
    studentId: uuid,
    status: z.enum(['present', 'absent', 'late']),
    remark: z.string().max(300).optional(),
  })).min(1),
});

const feeStructureSchema = z.object({
  classId: z.number().int(),
  termId: z.number().int(),
  category: z.string().min(1).max(60),
  amount: z.number().nonnegative(),
});

const feePaymentSchema = z.object({
  studentId: uuid,
  termId: z.number().int(),
  amount: z.number().positive(),
  paidOn: z.string().optional(),
  reference: z.string().max(80).optional(),
  method: z.enum(['mpesa', 'bank', 'cash', 'cheque', 'other']).optional(),
});

// When parents are expected to have paid how much (cumulative). Order and the 100% rule are
// checked in the controller so the error message can say exactly what is wrong; an empty list clears it.
const feeScheduleSchema = z.object({
  termId: z.number().int(),
  milestones: z.array(z.object({ dueDate: z.string(), percent: z.number().gt(0).max(100) })).max(4),
});

const feeReminderSchema = z.object({
  studentId: uuid,
  termId: z.number().int().optional(),
});

const announcementSchema = z.object({
  type: z.enum(['announcement', 'event', 'activity']).default('announcement'),
  title: z.string().min(1).max(150),
  body: z.string().min(1),
  classId: z.number().int().optional(),
  eventDate: z.string().optional(),
  venue: z.string().max(150).optional(),
  isPublic: z.boolean().default(false),
});

const gradingScaleSchema = z.object({
  scale: z.array(z.object({
    min: z.number().min(0).max(100),
    max: z.number().min(0).max(100),
    grade: z.string().min(1).max(5),
    points: z.number().int().min(0).max(20).optional(),
    label: z.string().max(40).optional(),
  })).min(1).max(20),
});

// The school's own details, editable from the admin portal. Everything but the name may be blank.
const optionalText = (max) => z.string().trim().max(max).optional();
const schoolProfileSchema = z.object({
  name: z.string().trim().min(2).max(150),
  shortName: optionalText(80),
  motto: optionalText(150),
  locality: optionalText(80),
  location: optionalText(150),
  address: optionalText(250),
  email: z.union([z.literal(''), z.string().trim().email().max(180)]).optional(),
  phone: optionalText(40),
  // footer: a full link or just the page name (checked and tidied in the controller)
  facebook: optionalText(200),
  instagram: optionalText(200),
  x: optionalText(200),
  youtube: optionalText(200),
  tiktok: optionalText(200),
  whatsapp: optionalText(40),
  whatsappLabel: optionalText(40),
  whatsapp2: optionalText(40),
  whatsapp2Label: optionalText(40),
  primaryColor: optionalText(9), // checked and tidied in the controller
});

const admissionEnquirySchema = z.object({
  guardianName: z.string().min(2).max(150),
  childName: z.string().min(2).max(150),
  gradeApplied: z.string().min(1).max(20),
  phone: z.string().min(7).max(30),
});

const contactMessageSchema = z.object({
  name: z.string().min(2).max(150),
  email: z.string().email(),
  message: z.string().min(1).max(3000),
});

const createTimetableSlotSchema = z.object({
  teacherId: uuid,
  classId: z.number().int(),
  subjectId: z.number().int(),
  dayOfWeek: z.number().int().min(1).max(5),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM, e.g. 09:00'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM, e.g. 10:00'),
});

const registerParentSchema = z.object({
  fullName: z.string().min(2).max(150),
  email: z.string().email(),
  phone: z.string().min(7).max(30),
  idNumber: z.string().max(20).optional(),
  studentId: uuid,
  relationship: z.enum(RELATIONSHIPS).default('guardian'),
});

const createSubjectSchema = z.object({
  name: z.string().trim().min(2).max(80),
  code: z.string().trim().max(20).optional().or(z.literal('')),
});

const updateContactStatusSchema = z.object({ status: z.enum(['new', 'read', 'closed']) });

const updateEnquiryStatusSchema = z.object({
  status: z.enum(['new', 'contacted', 'closed']),
});

const { isDateString } = require('../services/feeStanding');
const dateString = z.string().refine(isDateString, { message: 'Use a date like 2026-10-27.' });
const paymentMethod = z.enum(['mpesa', 'bank', 'cash', 'cheque', 'other']);

// Money out. How it was paid and to whom are optional so older habits keep working, but the screens ask for them.
const createExpenseSchema = z.object({
  category: z.string().min(1).max(60),
  description: z.string().max(2000).optional(),
  amount: z.number().positive().max(999999999),
  expenseDate: dateString.optional(),
  termId: z.number().int().optional(),
  method: paymentMethod.optional(),
  reference: z.string().trim().max(80).optional(),
  paidTo: z.string().trim().max(120).optional(),
});

// A message between staff: plain text, up to 4000 characters (the service trims and tidies it).
const sendMessageSchema = z.object({ body: z.string().min(1).max(8000) });

// Money in that is not school fees: government capitation, donations, hire of facilities, and so on.
const createIncomeSchema = z.object({
  category: z.string().trim().min(1).max(60),
  description: z.string().max(2000).optional(),
  amount: z.number().positive().max(999999999),
  receivedOn: dateString.optional(),
  method: paymentMethod,
  reference: z.string().trim().max(80).optional(),
  receivedFrom: z.string().trim().max(120).optional(),
  termId: z.number().int().optional(),
});

// What was in the account on the day the school started using the system.
const openingBalanceSchema = z.object({
  amount: z.number().min(-999999999).max(999999999),
  asOf: dateString,
  note: z.string().trim().max(200).optional(),
});

module.exports = {
  loginSchema,
  createUserSchema,
  updateUserSchema,
  createStudentSchema,
  linkParentSchema,
  createClassSchema,
  assignTeacherSchema,
  createAssessmentSchema,
  enterMarkSchema,
  bulkMarksSchema,
  reviewAssessmentSchema,
  markAttendanceSchema,
  feeStructureSchema,
  feePaymentSchema,
  feeScheduleSchema,
  feeReminderSchema,
  announcementSchema,
  gradingScaleSchema,
  schoolProfileSchema,
  admissionEnquirySchema,
  contactMessageSchema,
  createTimetableSlotSchema,
  registerParentSchema,
  setClassTeacherSchema,
  createExpenseSchema,
  createIncomeSchema,
  sendMessageSchema,
  openingBalanceSchema,
  updateEnquiryStatusSchema,
  updateContactStatusSchema,
  createSubjectSchema,
  RELATIONSHIPS,
};
